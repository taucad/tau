import { AsyncLocalStorage } from 'node:async_hooks';
import type postgres from 'postgres';
import { recordQueryError } from '#pool-instrumentation.js';
import type { DatabasePool } from '#pool-instrumentation.js';

/** What Drizzle passes `unsafe`. */
type StatementArguments = readonly [
  text: string,
  parameters?: Array<postgres.ParameterOrJSON<never>>,
  options?: postgres.UnsafeQueryOptions,
];
type Statement = ReturnType<typeof preparedStatement>;

/** A statement that is kept prepared on the connection it runs on. */
const preparedStatement = (client: postgres.Sql, [text, parameters, options]: StatementArguments) =>
  client.unsafe(text, parameters, { ...options, prepare: true });

/**
 * The client with every statement that has parameters kept prepared on its connection.
 *
 * postgres.js asks the server for the parameter types of a statement it has not prepared, which costs one more
 * round trip each time it runs; a prepared one costs that once per connection. Drizzle turns preparation off per
 * query unless the query was named, so the client option alone changes nothing and it is turned on here.
 *
 * Only for paths whose statement text does not vary with the data (an `in` list of varying length is a new
 * statement each time), because every connection keeps each distinct statement.
 *
 * @param client - The postgres.js client.
 * @returns A client that behaves as `client` does.
 */
export const keepPrepared = (client: postgres.Sql): postgres.Sql =>
  new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'unsafe') {
        /* oxlint-disable-next-line typescript/promise-function-async -- Drizzle calls `.values()` on what `unsafe` returns */
        return (...statement: StatementArguments) => preparedStatement(target, statement);
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });

type Held = {
  readonly position: number;
  readonly query: Statement;
  readonly resolve: (rows: unknown) => void;
  readonly reject: (error: unknown) => void;
};

/** The statements one `together` call has issued and not yet sent. */
class StatementBatch {
  #held: Held[] = [];

  public constructor(
    private readonly client: postgres.Sql,
    private readonly pool: DatabasePool,
  ) {}

  /**
   * Holds a statement until every item has issued its own.
   *
   * @param position - The item that issued it; statements are sent in this order.
   * @param query - The statement, not yet run.
   * @returns Its rows, once the whole batch has committed.
   */
  public async hold(position: number, query: Statement): Promise<unknown> {
    if (this.#held.length === 0) {
      /* An immediate runs once the microtasks have drained, which is when every item that does not wait for
         something else has issued its statement. */
      setImmediate(() => {
        void this.#send();
      });
    }
    return new Promise((resolve, reject) => {
      this.#held.push({ position, query, resolve, reject });
    });
  }

  async #send(): Promise<void> {
    const held = this.#held.toSorted((left, right) => left.position - right.position);
    this.#held = [];
    try {
      const results: readonly unknown[] = await this.client.batch(held.map(({ query }) => query));
      for (const [index, { resolve }] of held.entries()) {
        resolve(results[index]);
      }
    } catch (error) {
      recordQueryError(this.pool, error);
      /* The statement that failed names the reason; the others only report that they were rolled back with it. */
      for (const { reject } of held) {
        reject(error);
      }
    }
  }
}

const current = new AsyncLocalStorage<{ readonly batch: StatementBatch; readonly position: number }>();

/**
 * Runs every item with the statements they issue collected into one batch.
 *
 * @param client - The postgres.js client to send on.
 * @param pool - The pool it is.
 * @param items - What to run; each gets the batch and its own position from the client {@link collecting} made.
 * @returns What the items returned, in order.
 */
export const collect = async (
  client: postgres.Sql,
  pool: DatabasePool,
  items: ReadonlyArray<() => Promise<unknown>>,
): Promise<unknown[]> => {
  const batch = new StatementBatch(client, pool);
  return Promise.all(items.map(async (item, position) => current.run({ batch, position }, item)));
};

/**
 * The client Drizzle runs on inside {@link collect}: a statement is handed to the batch instead of the server.
 *
 * @param client - The postgres.js client, which builds the statements.
 * @returns A client that can only run statements, not open a transaction: the batch is one.
 */
export const collecting = (client: postgres.Sql): postgres.Sql =>
  new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'unsafe') {
        /* oxlint-disable-next-line typescript/promise-function-async -- Drizzle calls `.values()` on what `unsafe` returns */
        return (...statement: StatementArguments) => {
          const scope = current.getStore();
          if (scope === undefined) {
            throw new Error('A batched statement was issued outside DatabaseService.together');
          }
          const query = preparedStatement(target, statement);
          const rows = scope.batch.hold(scope.position, query);
          return Object.assign(rows, {
            values: async () => {
              /* Marks the statement to answer with rows of values; the batch runs it. */
              void query.values();
              return rows;
            },
          });
        };
      }
      if (property === 'begin') {
        return () => {
          throw new Error('DatabaseService.together is already one transaction');
        };
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
