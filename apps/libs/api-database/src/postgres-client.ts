import type { ConnectionOptions } from 'node:tls';
import postgres from 'postgres';
import { applicationNameOf } from '#application-name.js';

/**
 * Supabase's private root, "Supabase Root 2021 CA", which signs every Supabase database server certificate.
 * SHA-256 fingerprint `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`,
 * valid until 2031-04-26. Published by Supabase as `prod-ca-2021.crt` (Database settings, SSL configuration).
 * It is pinned in source because the commands ship as single-file bundles; a test checks the fingerprint and
 * fails a year before it expires.
 */
export const supabaseRootCertificate = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

/** `sslmode` values that let a connection fall back to plaintext or skip TLS altogether. */
const plaintextModes = new Set(['disable', 'allow', 'prefer']);

/** How a database URL is reached: plaintext on the local machine, verified TLS everywhere else. */
export type DatabaseTransport =
  | { readonly tls: false; readonly host: string }
  | {
      readonly tls: true;
      readonly host: string;
      readonly options: ConnectionOptions;
    };

/**
 * Whether a host is this machine: `localhost`, a `.localhost` name, the IPv4 loopback block or `::1`.
 *
 * @param host - The host, without IPv6 brackets.
 * @returns Whether traffic to it never leaves the machine.
 */
export const isLoopbackHost = (host: string): boolean => {
  const name = host.toLowerCase();
  if (name === 'localhost' || name.endsWith('.localhost')) {
    return true;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(name)) {
    return name.startsWith('127.');
  }
  return name === '::1' || name === '0:0:0:0:0:0:0:1';
};

/**
 * The transport policy for one database URL (incident 2026-12-17-database-connections-without-tls).
 *
 * A Unix socket or a loopback host may be plaintext: development, tests and CI. Every other host gets TLS with the
 * server's certificate and host name verified against Supabase's root alone, which signs both the direct host and the
 * session pooler (Supabase documents `verify-full` with it for each), and a URL that
 * asks for a mode that could fall back to plaintext is refused, so neither a hand-set URL nor `PGSSLMODE` can
 * downgrade it.
 *
 * @param url - A `postgres://` or `postgresql://` URL.
 * @returns The transport the client must use.
 * @throws When the URL does not parse, or asks a remote host for a plaintext-capable `sslmode`.
 */
export const databaseTransportOf = (url: string): DatabaseTransport => {
  // The WHATWG parser refuses some forms postgres.js accepts (`postgres://user@/db?host=/socket`, several hosts),
  // so the authority is read the way postgres.js reads it.
  const match = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?([^/?#]*)[^?#]*(?:\?([^#]*))?/iu.exec(url);
  if (match === null) {
    // The URL carries a password: never echo it.
    throw new Error('The database URL does not parse');
  }
  const query = new URLSearchParams(match[2] ?? '');
  const socketHost = query.get('host');
  const hosts =
    socketHost === null
      ? (match[1] ?? '').split(',').map((entry) => {
          const host = decodeURIComponent(entry);
          return host.startsWith('[') ? host.slice(1, host.indexOf(']')) : (host.split(':')[0] ?? '');
        })
      : [socketHost];
  const remote = hosts.filter((host) => host !== '' && !host.startsWith('/') && !isLoopbackHost(host));
  const host = hosts.join(',');
  if (remote.length === 0) {
    return { tls: false, host };
  }
  const mode = query.get('sslmode');
  if (mode !== null && plaintextModes.has(mode)) {
    throw new Error(
      `The database URL for ${host} asks for sslmode=${mode}; a database off this machine needs verified TLS`,
    );
  }
  return {
    tls: true,
    host,
    options: {
      ca: supabaseRootCertificate,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
  };
};

/** The port Supabase's pooler serves transaction mode on; its session mode and the database itself use 5432. */
const transactionPoolerPort = '6543';

/**
 * Whether a URL reaches Supabase's pooler in transaction mode, where a prepared statement does not outlive its
 * transaction.
 *
 * @param url - A `postgres://` or `postgresql://` URL.
 * @returns True for the transaction-mode port.
 */
export const isTransactionPooler = (url: string): boolean =>
  /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?[^/?#]*:(\d+)(?:[/?#]|$)/iu.exec(url)?.[1] === transactionPoolerPort;

/** The postgres.js options for {@link createPostgresClient}: everything but `ssl`, which the transport policy owns. */
export type PostgresClientOptions = Omit<postgres.Options<Record<string, postgres.PostgresType>>, 'ssl'>;

/**
 * The only way Tau code opens a PostgreSQL client (`tau-lint/no-postgres-client-outside-api-database`). It applies
 * {@link databaseTransportOf}, so every remote connection is encrypted and its server authenticated.
 *
 * @param url - The database URL.
 * @param options - postgres.js options other than `ssl`.
 * @returns The client.
 */
export const createPostgresClient = (url: string, options: PostgresClientOptions = {}): postgres.Sql => {
  const transport = databaseTransportOf(url);
  return postgres(url, {
    ...options,
    ...(transport.tls ? { ssl: transport.options } : {}),
  });
};

/**
 * Opens one connection to a database URL through {@link createPostgresClient} and runs `select 1`. The release
 * command runs it on the API's `DATABASE_URL` before any DDL, so a server certificate the API would refuse fails
 * the release instead of the new Machines.
 *
 * @param url - The database URL.
 * @returns The transport that connected.
 * @throws The connection's error, when the server is unreachable or its certificate does not verify.
 */
export const probeDatabaseTransport = async (url: string): Promise<DatabaseTransport> => {
  const transport = databaseTransportOf(url);
  const client = createPostgresClient(url, {
    max: 1,
    prepare: false,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- postgres.js option name
    connect_timeout: 10,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- PostgreSQL startup parameter name
    connection: { application_name: applicationNameOf('release') },
  });
  try {
    await client`select 1`;
  } finally {
    await client.end({ timeout: 5 });
  }
  return transport;
};
