/** The part of OpenSCAD that a formula is written in: values, functions, and the files that hold them. */

/** An expression. */
export type Expression =
  | Readonly<{ kind: 'number'; value: number }>
  | Readonly<{ kind: 'text'; value: string }>
  | Readonly<{ kind: 'name'; name: string }>
  | Readonly<{ kind: 'vector'; items: readonly Expression[] }>
  | Readonly<{ kind: 'unary'; operator: '-' | '+' | '!'; value: Expression }>
  | Readonly<{ kind: 'binary'; operator: BinaryOperator; left: Expression; right: Expression }>
  | Readonly<{ kind: 'choice'; condition: Expression; yes: Expression; no: Expression }>
  | Readonly<{ kind: 'index'; base: Expression; index: Expression }>
  | Readonly<{ kind: 'let'; bindings: ReadonlyArray<Readonly<{ name: string; value: Expression }>>; body: Expression }>
  | Readonly<{ kind: 'call'; name: string; values: readonly Argument[] }>;

/** An argument, with its name where it is written. */
export type Argument = Readonly<{ name?: string; value: Expression }>;

/** What a function takes. */
export type FunctionParameter = Readonly<{ name: string; value?: Expression }>;

/** What a file says, in order. */
export type Statement =
  | Readonly<{ kind: 'value'; name: string; value: Expression; line: number }>
  | Readonly<{
      kind: 'function';
      name: string;
      parameters: readonly FunctionParameter[];
      body: Expression;
      line: number;
    }>
  | Readonly<{ kind: 'include' | 'use'; path: string; line: number }>;

const levels = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']] as const;

/** An operator between two values. */
export type BinaryOperator = (typeof levels)[number][number] | '^';

/** Something in a formula that is not right, and its line in the file that it is in. */
export class FormulaError extends Error {
  public readonly line: number | undefined;

  public constructor(message: string, line?: number) {
    super(message);
    this.name = 'FormulaError';
    this.line = line;
  }
}

type Token = Readonly<{ kind: 'number' | 'text' | 'name' | 'path' | 'sign' | 'end'; text: string; line: number }>;

const tokenPattern =
  /(?<space>\s+|\/\/[^\n]*|\/\*[\S\s]*?\*\/)|(?<file>\b(?:include|use)\s*<[^\n>]*>)|(?<number>(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)|(?<text>"(?:\\[\S\s]|[^"\\])*")|(?<name>\$?[A-Z_a-z]\w*)|(?<sign>\|\||&&|[!<=>]=|[!#%()*+,./:;<=>?[\]^{}-])/gy;

const tokensOf = (source: string): Token[] => {
  const tokens: Token[] = [];
  let line = 1;
  let at = 0;
  while (at < source.length) {
    tokenPattern.lastIndex = at;
    const match = tokenPattern.exec(source);
    if (!match) {
      throw new FormulaError(`“${source[at]}” does not belong here`, line);
    }
    const { file, number, text, name, sign } = match.groups!;
    if (file !== undefined) {
      const [word = '', path = ''] = file.split(/\s*[<>]/u);
      tokens.push({ kind: 'name', text: word, line }, { kind: 'path', text: path, line });
    } else if (number !== undefined) {
      tokens.push({ kind: 'number', text: number, line });
    } else if (text !== undefined) {
      tokens.push({ kind: 'text', text, line });
    } else if (name !== undefined) {
      tokens.push({ kind: 'name', text: name, line });
    } else if (sign !== undefined) {
      tokens.push({ kind: 'sign', text: sign, line });
    }
    line += match[0].split('\n').length - 1;
    at = tokenPattern.lastIndex;
  }
  tokens.push({ kind: 'end', text: 'the end of the file', line });
  return tokens;
};

const escapes: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r' };
const members = ['x', 'y', 'z'];

class Parser {
  private at = 0;
  private readonly tokens: readonly Token[];

  public constructor(source: string) {
    this.tokens = tokensOf(source);
  }

  public statements(): Statement[] {
    const found: Statement[] = [];
    while (this.peek().kind !== 'end') {
      if (!this.takes(';')) {
        found.push(this.statement());
      }
    }
    return found;
  }

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.at + ahead, this.tokens.length - 1)]!;
  }

  private next(): Token {
    const token = this.peek();
    this.at++;
    return token;
  }

  private is(sign: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === 'sign' && token.text === sign;
  }

  private takes(sign: string): boolean {
    const isNext = this.is(sign);
    if (isNext) {
      this.at++;
    }
    return isNext;
  }

  private expect(sign: string): void {
    const token = this.peek();
    if (!this.takes(sign)) {
      throw new FormulaError(
        `“${sign}” belongs before ${token.kind === 'end' ? token.text : `“${token.text}”`}`,
        token.line,
      );
    }
  }

  private name(): string {
    const token = this.next();
    if (token.kind !== 'name') {
      throw new FormulaError(`A name belongs in place of “${token.text}”`, token.line);
    }
    return token.text;
  }

  private statement(): Statement {
    const { line, text, kind } = this.peek();
    if (kind === 'name' && this.peek(1).kind === 'path') {
      this.next();
      return { kind: text === 'use' ? 'use' : 'include', path: this.next().text, line };
    }
    if (kind === 'name' && text === 'function') {
      this.next();
      const name = this.name();
      this.expect('(');
      const parameters: FunctionParameter[] = [];
      while (!this.takes(')')) {
        const parameter = this.name();
        parameters.push(this.takes('=') ? { name: parameter, value: this.expression() } : { name: parameter });
        if (!this.is(')')) {
          this.expect(',');
        }
      }
      this.expect('=');
      const body = this.expression();
      this.expect(';');
      return { kind: 'function', name, parameters, body, line };
    }
    if (kind === 'name' && this.is('=', 1)) {
      const name = this.name();
      this.expect('=');
      const value = this.expression();
      this.expect(';');
      return { kind: 'value', name, value, line };
    }
    throw new FormulaError(`Only values and functions belong in a formula, not “${text}”`, line);
  }

  private expression(): Expression {
    const { kind, text } = this.peek();
    if (kind === 'name' && text === 'let' && this.is('(', 1)) {
      this.next();
      this.expect('(');
      const bindings: Array<{ name: string; value: Expression }> = [];
      while (!this.takes(')')) {
        const name = this.name();
        this.expect('=');
        bindings.push({ name, value: this.expression() });
        if (!this.is(')')) {
          this.expect(',');
        }
      }
      return { kind: 'let', bindings, body: this.expression() };
    }
    const condition = this.level(0);
    if (!this.takes('?')) {
      return condition;
    }
    const yes = this.expression();
    this.expect(':');
    return { kind: 'choice', condition, yes, no: this.expression() };
  }

  private level(depth: number): Expression {
    const operators = levels[depth];
    if (!operators) {
      return this.unary();
    }
    let left = this.level(depth + 1);
    for (;;) {
      const operator = operators.find((sign) => this.is(sign));
      if (operator === undefined) {
        return left;
      }
      this.next();
      left = { kind: 'binary', operator, left, right: this.level(depth + 1) };
    }
  }

  private unary(): Expression {
    for (const operator of ['-', '+', '!'] as const) {
      if (this.takes(operator)) {
        return { kind: 'unary', operator, value: this.unary() };
      }
    }
    const base = this.postfix();
    // A power binds tighter than a sign before it, and its own right side can have one.
    return this.takes('^') ? { kind: 'binary', operator: '^', left: base, right: this.unary() } : base;
  }

  private postfix(): Expression {
    let base = this.primary();
    for (;;) {
      if (this.takes('[')) {
        base = { kind: 'index', base, index: this.expression() };
        this.expect(']');
      } else if (this.is('.') && this.peek(1).kind === 'name') {
        this.next();
        const { text, line } = this.next();
        const place = members.indexOf(text);
        if (place === -1) {
          throw new FormulaError(`There is no “.${text}”`, line);
        }
        base = { kind: 'index', base, index: { kind: 'number', value: place } };
      } else {
        return base;
      }
    }
  }

  private primary(): Expression {
    const { kind, text, line } = this.next();
    if (kind === 'number') {
      return { kind: 'number', value: Number(text) };
    }
    if (kind === 'text') {
      return {
        kind: 'text',
        value: text.slice(1, -1).replaceAll(/\\([\s\S])/gu, (_, letter: string) => escapes[letter] ?? letter),
      };
    }
    if (kind === 'name') {
      if (text === 'true' || text === 'false') {
        return { kind: 'number', value: text === 'true' ? 1 : 0 };
      }
      return this.takes('(') ? { kind: 'call', name: text, values: this.callValues() } : { kind: 'name', name: text };
    }
    if (kind === 'sign' && text === '(') {
      const value = this.expression();
      this.expect(')');
      return value;
    }
    if (kind === 'sign' && text === '[') {
      const items: Expression[] = [];
      while (!this.takes(']')) {
        items.push(this.expression());
        if (!this.is(']')) {
          this.expect(',');
        }
      }
      return { kind: 'vector', items };
    }
    throw new FormulaError(`A value belongs in place of ${kind === 'end' ? text : `“${text}”`}`, line);
  }

  private callValues(): Argument[] {
    const values: Argument[] = [];
    while (!this.takes(')')) {
      const name = this.peek().kind === 'name' && this.is('=', 1) ? this.name() : undefined;
      if (name !== undefined) {
        this.expect('=');
      }
      values.push({ ...(name === undefined ? {} : { name }), value: this.expression() });
      if (!this.is(')')) {
        this.expect(',');
      }
    }
    return values;
  }
}

/**
 * Read a file with values and functions.
 *
 * @param source - Its text.
 * @returns Its statements, in order.
 * @throws FormulaError where it holds anything else.
 */
export const readFormulaSource = (source: string): Statement[] => new Parser(source).statements();
