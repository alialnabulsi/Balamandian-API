// Search projection only, never a renderer or a replacement for stored Markdown.
// Keep readable labels/code; omit formatting, reference definitions and link targets.
export function guideVisibleText(markdown: string): string {
  const definitions = new Set<string>();
  const lines = markdown.split('\n');
  const literals: string[] = [];
  let marker = '\uE000guide-code-';
  while (markdown.includes(marker)) marker += 'x';
  const protect = (literal: string) => {
    literals.push(literal);
    return `${marker}${literals.length - 1}\uE001`;
  };
  const content: string[] = [];
  let fence: { character: string; length: number } | undefined;
  for (const line of lines) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (close?.[0] === fence.character && close.length >= fence.length)
        fence = undefined;
      else content.push(protect(line));
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open) {
      fence = { character: open[0]!, length: open.length };
      continue;
    }
    const definition = /^ {0,3}\[([^\]]+)\]:\s*\S/.exec(line);
    if (definition) {
      definitions.add(definition[1]!.trim().toLowerCase());
      continue;
    }
    if (/^\s*(?:[-*_]\s*){3,}$|^\s*[=-]+\s*$/.test(line)) continue;
    content.push(
      line
        .replace(/^\s*(?:>\s*)+/, '')
        .replace(/^ {0,3}#{1,6}\s+/, '')
        .replace(/\s+#+\s*$/, '')
        .replace(/^\s*(?:[-+*]|\d+[.)])\s+/, ''),
    );
  }
  return content
    .join('\n')
    .replace(/(`+)([\s\S]*?)\1(?!`)/g, (_, _ticks: string, code: string) =>
      protect(code.replace(/\s+/g, ' ')),
    )
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g,
      (_, literal: string) => protect(literal),
    )
    .replace(/!?\[([^\]]*)\]\((?:[^()\\]|\\.|\([^()]*\))*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\[([^\]]*)\]/g, (_, label: string) => label)
    .replace(/\[([^\]]+)\]/g, (whole: string, label: string) =>
      definitions.has(label.trim().toLowerCase()) ? label : whole,
    )
    .replace(/<(https?:\/\/[^>]+|[^ <>]+@[^ <>]+)>/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/(\*{1,3}|_{1,3}|~~)(\S[\s\S]*?\S|\S)\1/g, '$2')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (whole: string, code: string) => {
      const point =
        code[0]?.toLowerCase() === 'x'
          ? Number.parseInt(code.slice(1), 16)
          : Number(code);
      return point > 0 &&
        point <= 0x10ffff &&
        !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point)
        : whole;
    })
    .replace(
      /&(amp|lt|gt|quot|apos|nbsp);/g,
      (_, name: string) =>
        ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[
          name
        ]!,
    )
    .replace(
      new RegExp(`${marker}(\\d+)\uE001`, 'g'),
      (_, index: string) => literals[Number(index)]!,
    )
    .replace(/\s+/g, ' ')
    .trim();
}
