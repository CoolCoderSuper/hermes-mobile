// Use Mermaid's DOM-free renderer. Literal colours work in native SVG, where
// CSS variables, external fonts and browser filters aren't available.
export async function renderDiagram(text: string, dark: boolean, width: number, id: string) {
  const { render } = await import('mermaid');
  const result = await render(id, text, {
    availableWidth: width,
    config: {
      theme: dark ? 'dark' : 'default',
      securityLevel: 'stricter', linkSchemes: [], deterministic: true,
      output: { cssVariables: false, dataAst: false },
      themeVariables: {
        fontFamily: 'sans-serif', dropShadow: 'none',
        mainBkg: dark ? '#1b3530' : '#e0eee6',
        nodeBorder: dark ? '#76cdb5' : '#226552',
        lineColor: dark ? '#a4adae' : '#4c5b58',
      },
      limits: { maxSourceLength: 16000, maxEdges: 250, maxNodes: 200, maxDepth: 24, maxOutputLength: 300000, maxLayoutWork: 100000 },
    },
  });
  if (!(result.width > 0 && result.height > 0 && result.width <= 8192 && result.height <= 8192) ||
      /<(?:image|feImage|foreignObject|script)\b/i.test(result.svg)) {
    throw new Error('Diagram cannot be displayed inline');
  }
  return result;
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// Decode only parsed text nodes, never markup or attributes.
export function diagramLabel(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]);
}

// Android backs each native SVG with an ARGB bitmap at physical screen density.
// Bound both the long edge and the pixel count, including in the zoomed viewer.
export function diagramScaleLimit(width: number, height: number, density: number, expanded: boolean) {
  const pixels = expanded ? 6_000_000 : 2_000_000;
  return Math.min(expanded ? 4 : 1, 8000 / (density * Math.max(width, height)),
    Math.sqrt(pixels / (width * height)) / density);
}
