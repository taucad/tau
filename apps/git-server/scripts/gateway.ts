/* oxlint-disable no-console -- a script run by hand */
/**
 * Stands between a Git client and the server, as tau-api does: writes the list of branches from the stored manifest,
 * signs a grant for each request, takes the receipt off the answer and checks it. Uses tau-api's own code for all of
 * these, so it shows whether the two sides agree.
 *
 * Usage: node --import tsx apps/git-server/scripts/gateway.ts
 *
 * Environment: UPSTREAM (http://127.0.0.1:3100), GATEWAY_PORT (3200), TAU_S3_ENDPOINT and TAU_S3_PRIVATE_BUCKET.
 * A client sets what the owner's plan has left with `git -c http.extraHeader='x-remaining-bytes: 1000'`.
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request as send } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream';
import { pipeline as copy } from 'node:stream/promises';
import { advertiseReferences } from '@taucad/api-git-core/advertisement';
import type { AdvertisementDialect } from '@taucad/api-git-core/advertisement';
import {
  developmentPublicKeysJson,
  developmentSigningKeyJson,
} from '@taucad/api-git-core/forwarding/contract/development-keys';
import { serviceAdvertisementPrefix } from '@taucad/api-git-core/git.constants';
import { readReceiptPrefix } from '@taucad/api-git-core/forwarding/contract/framing';
import { grantHeader, mintGrant, storagePath } from '@taucad/api-git-core/forwarding/contract/grant';
import type { StorageGrantFacts, StorageOperation } from '@taucad/api-git-core/forwarding/contract/grant';
import { parsePublicKeys, parseSigningKey } from '@taucad/api-git-core/forwarding/contract/keys';
import { verifyReceipt } from '@taucad/api-git-core/forwarding/contract/receipt';
import { decodeManifest } from '@taucad/api-git-core/store/manifest';
import type { Manifest } from '@taucad/api-git-core/store/manifest';

const setting = (name: string, otherwise: string): string => process.env[name] ?? otherwise;
const upstream = setting('UPSTREAM', 'http://127.0.0.1:3100');
const port = Number(setting('GATEWAY_PORT', '3200'));
const bucket = setting('TAU_S3_PRIVATE_BUCKET', 'tau-content-private');
const owner = 'user_gateway';
const key = parseSigningKey(developmentSigningKeyJson('grant'), 'grant');
const receiptKeys = parsePublicKeys(developmentPublicKeysJson('receipt'), 'receipt');
const recorded = new Map<string, number>();

/* Curl signs requests to the bucket by itself, so this needs no library. */
const readManifest = (project: string): Manifest | undefined => {
  const endpoint = setting('TAU_S3_ENDPOINT', 'http://127.0.0.1:9000');
  const user = `${setting('TAU_S3_ACCESS_KEY_ID', 'tauminio')}:${setting('TAU_S3_SECRET_ACCESS_KEY', 'tauminio-dev-secret')}`;
  const signing = ['--silent', '--noproxy', '127.0.0.1', '--aws-sigv4', 'aws:amz:auto:s3', '--user', user];
  const bytes = execFileSync('curl', [
    ...signing,
    `${endpoint}/${bucket}/tenants/${owner}/repos/${project}/manifest.json`,
  ]);
  return bytes.subarray(0, 1).toString() === '{' ? decodeManifest(new Uint8Array(bytes)) : undefined;
};

const note = (project: string, receipt: string | undefined): void => {
  if (receipt === undefined) {
    return;
  }
  const opened = verifyReceipt(receipt, { keys: receiptKeys });
  if (!opened.ok) {
    throw new Error(`The API would refuse this receipt: ${opened.reason}`);
  }
  recorded.set(project, Math.max(recorded.get(project) ?? 0, opened.receipt.generation));
  const { kind, generation, movedRefs, reachableLfsOids, retainedBytes } = opened.receipt;
  console.log(JSON.stringify({ project, kind, generation, movedRefs, reachableLfsOids, retainedBytes }));
};

const ask = async (args: {
  readonly project: string;
  readonly operation: StorageOperation;
  readonly facts: Partial<StorageGrantFacts>;
  readonly headers: Record<string, string>;
  readonly body: IncomingMessage;
}): Promise<IncomingMessage> => {
  const path = storagePath(args.project as StorageGrantFacts['project'], args.operation);
  const { token } = mintGrant(
    {
      method: 'POST',
      path,
      owner: owner as StorageGrantFacts['owner'],
      project: args.project as StorageGrantFacts['project'],
      callerId: owner as StorageGrantFacts['callerId'],
      committedBy: owner,
      remainingBytes: 1024 ** 3,
      storageLimitBytes: 1024 ** 3,
      recordedGeneration: recorded.get(args.project) ?? 0,
      route: { store: 'r2', authoritative: true },
      ...args.facts,
    },
    { key },
  );
  const call = send(`${upstream}${path}`, { method: 'POST', headers: { ...args.headers, [grantHeader]: token } });
  const answered = once(call, 'response');
  /* The server may answer before it has read everything, so an error here is not the end. */
  pipeline(args.body, call, () => undefined);
  const [answer] = (await answered) as [IncomingMessage];
  return answer;
};

const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
  const url = new URL(request.url ?? '/', 'http://gateway');
  /* An operation of its own for the tests: POST /<project>/<operation>?<grant facts as JSON in `facts`>. */
  const plain =
    /^\/([\w-]+)\/(remove-ref|derive|git-read|tombstone|preview|version|version-name|settle|artifact-[a-z-]+)$/u.exec(
      url.pathname,
    );
  if (plain !== null) {
    const answer = await ask({
      project: plain[1]!,
      operation: plain[2] as StorageOperation,
      facts: JSON.parse(url.searchParams.get('facts') ?? '{}') as Partial<StorageGrantFacts>,
      headers: {},
      body: request,
    });
    response.writeHead(answer.statusCode ?? 500, answer.headers);
    await copy(answer, response);
    return;
  }
  const match = /^\/([\w-]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/u.exec(url.pathname);
  if (match === null) {
    response.writeHead(404).end();
    return;
  }
  const project = match[1]!;
  if (match[2] === 'info/refs') {
    const service = url.searchParams.get('service') as 'git-upload-pack' | 'git-receive-pack';
    const dialectAnswer = await fetch(`${upstream}/v1/dialect`);
    const dialect = (await dialectAnswer.json()) as AdvertisementDialect;
    const manifest = readManifest(project);
    if (manifest?.tombstone) {
      response.writeHead(410).end();
      return;
    }
    response.writeHead(200, { 'content-type': `application/x-${service}-advertisement` });
    response.write(serviceAdvertisementPrefix(service));
    response.end(advertiseReferences({ service, refs: manifest?.refs ?? {}, dialect }));
    return;
  }
  const encoding = request.headers['content-encoding'];
  const answer = await ask({
    project,
    operation: match[2] as StorageOperation,
    facts:
      request.headers['x-remaining-bytes'] === undefined
        ? {}
        : { remainingBytes: Number(request.headers['x-remaining-bytes']), quotaSentence: 'Your plan is full.' },
    headers: encoding === undefined ? {} : { 'content-encoding': encoding },
    body: request,
  });
  if (answer.statusCode !== 200) {
    const body = await text(answer);
    console.log(`${String(answer.statusCode)} ${body}`);
    response.writeHead(answer.statusCode ?? 500, { 'content-type': 'text/plain' });
    response.end((JSON.parse(body || '{}') as { message?: string }).message);
    return;
  }
  note(project, await readReceiptPrefix(answer));
  response.writeHead(200, { 'content-type': answer.headers['content-type'] });
  await copy(answer, response);
};

createServer(async (request, response) => {
  try {
    await serve(request, response);
  } catch (error) {
    console.error(error);
    if (response.headersSent) {
      response.destroy();
    } else {
      response.writeHead(500).end(String(error));
    }
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`listening on ${String(port)}`);
});
