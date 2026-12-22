// Runs in the browser: turn a receipt on the page into a PNG file, with nothing but the browser itself.
export async function savePicture(receipt, css, name) {
  const margin = 28;
  const scale = 2;
  const { width, height } = receipt.getBoundingClientRect();
  const full = [width + 2 * margin, height + 2 * margin].map(Math.ceil);
  const size = getComputedStyle(document.documentElement).fontSize;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${full[0] * scale}" height="${full[1] * scale}" viewBox="0 0 ${full[0]} ${full[1]}">`
    + `<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="padding:${margin}px;font-size:${size}"><style>${css.replace(/[<&]/g, char => char === '<' ? '&lt;' : '&amp;')}</style>${new XMLSerializer().serializeToString(receipt)}</div></foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: full[0] * scale, height: full[1] * scale });
  const board = canvas.getContext('2d');
  board.fillStyle = '#e7e2d6';
  board.fillRect(0, 0, canvas.width, canvas.height);
  board.drawImage(image, 0, 0);
  const file = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
