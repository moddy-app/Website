// A member's text, read as Discord reads it. Raw HTML is escaped (html: false)
// and only https addresses become links, so the result can be set as
// innerHTML. Anything added here must go through markdown-it tokens, never
// string replacements on its output.

import MarkdownIt, {Token} from 'markdown-it';

const md = new MarkdownIt({html: false, breaks: true, linkify: true});

// A picture would let a page report its visitors to another server.
md.disable('image');
md.validateLink = (url) => /^https:\/\//i.test(url);
md.linkify.set({fuzzyLink: false, fuzzyEmail: false});

md.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  tokens[index].attrs!.push(['target', '_blank'], ['rel', 'noopener noreferrer nofollow']);
  return self.renderToken(tokens, index, options);
};

// __text__ underlines on Discord, **text** is bold.
md.renderer.rules.strong_open = (tokens, index) =>
  tokens[index].markup === '__' ? '<u>' : '<strong>';
md.renderer.rules.strong_close = (tokens, index) =>
  tokens[index].markup === '__' ? '</u>' : '</strong>';

// -# small text
md.block.ruler.before(
  'paragraph',
  'subtext',
  (state, start, _end, silent) => {
    const from = state.bMarks[start] + state.tShift[start];
    if (!state.src.startsWith('-# ', from)) return false;
    if (!silent) {
      state.push('subtext_open', 'p', 1).attrs = [['class', 'subtext']];
      const inline = state.push('inline', '', 0);
      inline.content = state.src.slice(from + 3, state.eMarks[start]).trim();
      inline.children = [];
      state.push('subtext_close', 'p', -1);
      state.line = start + 1;
    }
    return true;
  },
  {alt: ['paragraph', 'blockquote', 'list']},
);

// ||spoiler||, hidden until clicked (team-page.css)
md.core.ruler.after('inline', 'spoiler', (state) => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.content.includes('||')) continue;
    const children: Token[] = [];
    const marks: Token[] = [];
    for (const token of block.children!) {
      if (token.type !== 'text') {
        children.push(token);
        continue;
      }
      token.content.split('||').forEach((part, index) => {
        if (index) {
          const mark = new state.Token('text', '', 0);
          mark.content = '||';
          marks.push(mark);
          children.push(mark);
        }
        if (part) {
          const text = new state.Token('text', '', 0);
          text.content = part;
          children.push(text);
        }
      });
    }
    // Marks go by pairs; a lone one stays as typed.
    marks.slice(0, marks.length - (marks.length % 2)).forEach((mark, index) => {
      const opening = index % 2 === 0;
      mark.type = opening ? 'spoiler_open' : 'spoiler_close';
      mark.tag = 'span';
      mark.nesting = opening ? 1 : -1;
      mark.content = '';
      if (opening) mark.attrs = [['class', 'spoiler'], ['tabindex', '0']];
    });
    block.children = children;
  }
});

export const renderMarkdown = (text: string) => md.render(text);
