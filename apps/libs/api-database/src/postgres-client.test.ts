import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPostgresClient,
  databaseTransportOf,
  isLoopbackHost,
  supabaseRootCertificate,
} from '#postgres-client.js';

describe('databaseTransportOf', () => {
  it.each([
    'postgresql://u:p@localhost:5432/tau_dev',
    'postgres://u:p@127.0.0.1:5432/tau_smoke',
    'postgres://u:p@[::1]:5432/db',
    'postgres://u:p@tau.localhost/db',
    'postgres://u@/db?host=/var/run/postgresql',
    'postgres://u:p@localhost/db?sslmode=disable',
  ])('lets the local machine stay plaintext: %s', (url) => {
    expect(databaseTransportOf(url).tls).toBe(false);
  });

  it.each([
    ['direct host', 'postgresql://postgres:p@db.abcdefghijklmnopqrst.supabase.co:5432/postgres'],
    ['session pooler', 'postgresql://postgres.ref:p@aws-0-us-west-1.pooler.supabase.com:5432/postgres'],
    ['verify-full already in the URL', 'postgresql://u:p@db.example.com/db?sslmode=verify-full'],
    ['require in the URL', 'postgresql://u:p@db.example.com/db?sslmode=require'],
    ['a private network address', 'postgresql://u:p@10.0.0.5/db'],
    ['a docker service name', 'postgresql://u:p@postgres:5432/db'],
    ['one remote host among several', 'postgresql://u:p@localhost:5432,db.example.com:5432/db'],
    ['a remote socket host parameter', 'postgresql://u:p@localhost/db?host=db.example.com'],
  ])('verifies TLS for a remote %s', (_label, url) => {
    const transport = databaseTransportOf(url);
    expect(transport.tls).toBe(true);
    if (!transport.tls) {
      return;
    }
    expect(transport.options.rejectUnauthorized).toBe(true);
    expect(transport.options.minVersion).toBe('TLSv1.2');
    expect(transport.options.ca).toContain(supabaseRootCertificate);
  });

  it.each(['disable', 'allow', 'prefer'])('refuses sslmode=%s for a remote host', (mode) => {
    expect(() => databaseTransportOf(`postgresql://u:secret@db.example.com/db?sslmode=${mode}`)).toThrow(
      `sslmode=${mode}`,
    );
  });

  it('never echoes the URL, which carries the password, when it does not parse', () => {
    expect(() => databaseTransportOf('not a url with secret-password')).toThrow('The database URL does not parse');
    try {
      databaseTransportOf('not a url with secret-password');
    } catch (error) {
      expect(String(error)).not.toContain('secret-password');
    }
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST', 'api.localhost', '127.0.0.1', '127.8.9.10', '::1'])('%s is local', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['localhost.example.com', '128.0.0.1', '10.0.0.1', '::2', 'db.supabase.co'])('%s is remote', (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe('supabaseRootCertificate', () => {
  const certificate = new X509Certificate(supabaseRootCertificate);

  it('is the published Supabase Root 2021 CA', () => {
    expect(certificate.subject).toContain('CN=Supabase Root 2021 CA');
    expect(certificate.fingerprint256).toBe(
      '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA',
    );
    expect(certificate.ca).toBe(true);
  });

  it('has more than a year left, so its replacement ships before it expires', () => {
    const yearAhead = Date.now() + 366 * 24 * 60 * 60 * 1000;
    expect(Date.parse(certificate.validTo)).toBeGreaterThan(yearAhead);
  });
});

describe('createPostgresClient', () => {
  let server: net.Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (server === undefined) {
        resolve();
        return;
      }
      server.close(() => {
        resolve();
      });
    });
    server = undefined;
  });

  /**
   * A front door that declines TLS and records whether a plaintext startup message followed.
   *
   * @returns Its port and what it saw.
   */
  const decliningServer = async (): Promise<{
    port: number;
    seen: string[];
  }> => {
    const seen: string[] = [];
    server = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', (data) => {
        const isSslRequest = data.length === 8 && data.readInt32BE(4) === 80_877_103;
        seen.push(isSslRequest ? 'ssl-request' : 'plaintext-startup');
        if (isSslRequest) {
          socket.write('N');
          socket.once('data', () => {
            seen.push('plaintext-startup');
            socket.destroy();
          });
        } else {
          socket.destroy();
        }
      });
    });
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    return {
      port: typeof address === 'object' && address !== null ? address.port : 0,
      seen,
    };
  };

  it('fails closed, before any startup message, when a remote server declines TLS', async () => {
    const { port, seen } = await decliningServer();
    // A remote name for the policy, pointed at the local front door through postgres.js's `host` option.
    const client = createPostgresClient(`postgresql://u:p@db.example.com:${port}/db`, {
      host: '127.0.0.1',
      port,
      max: 1,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- postgres.js option name
      connect_timeout: 3,
      backoff: () => 0,
    });
    await expect(client`select 1`).rejects.toMatchObject({
      code: 'SSL_NOT_SUPPORTED',
    });
    await client.end({ timeout: 1 });
    expect(seen).toEqual(['ssl-request']);
  });

  it('refuses a remote URL that asks for plaintext before opening a socket', () => {
    expect(() => createPostgresClient('postgresql://u:p@db.example.com/db?sslmode=disable')).toThrow('sslmode=disable');
  });
});
