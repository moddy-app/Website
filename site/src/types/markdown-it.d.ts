// markdown-it ships no types: only what src/team/markdown.ts uses.
declare module 'markdown-it' {
  export interface Token {
    type: string;
    tag: string;
    nesting: number;
    markup: string;
    content: string;
    attrs: [string, string][] | null;
    children: Token[] | null;
  }
  interface State {
    src: string;
    line: number;
    bMarks: number[];
    eMarks: number[];
    tShift: number[];
    tokens: Token[];
    Token: new (type: string, tag: string, nesting: number) => Token;
    push(type: string, tag: string, nesting: number): Token;
  }
  export default class MarkdownIt {
    constructor(options?: Record<string, unknown>);
    render(source: string): string;
    disable(rule: string): this;
    validateLink: (url: string) => boolean;
    linkify: {set(options: Record<string, boolean>): void};
    core: {ruler: {after(name: string, rule: string, fn: (state: State) => void): void}};
    block: {
      ruler: {
        before(
          name: string,
          rule: string,
          fn: (state: State, start: number, end: number, silent: boolean) => boolean,
          options?: {alt: string[]},
        ): void;
      };
    };
    renderer: {rules: Record<string, (tokens: Token[], index: number, options: unknown, env: unknown, self: any) => string>};
  }
}
