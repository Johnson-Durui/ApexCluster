// Ways out of the window for a receipt: a real printer, a picture. The saved page comes from the server.

/** Print the receipt and nothing else of the workbench. */
export function printReceipt(receipt: Element): void {
  const root = document.documentElement;
  const stand = document.createElement('div');
  stand.className = 'receipt-print';
  stand.append(receipt.cloneNode(true));
  document.body.append(stand);
  root.dataset.print = 'receipt';
  window.addEventListener('afterprint', () => { stand.remove(); delete root.dataset.print; }, { once: true });
  window.print();
}

/** A PNG file. The style sheet and the two small fonts are only loaded when somebody asks for a picture. */
export async function saveReceiptPicture(receipt: Element, name: string): Promise<void> {
  const [{ savePicture }, css, regular, bold] = await Promise.all([
    import('../../../../receipt/src/picture.mjs'),
    import('../../../../receipt/src/paper.css?raw'),
    import('../../../../receipt/src/receipt-mono-400.woff2?inline'),
    import('../../../../receipt/src/receipt-mono-700.woff2?inline'),
  ]);
  await savePicture(receipt, css.default.replace('receipt-mono-400.woff2', regular.default).replace('receipt-mono-700.woff2', bold.default), name);
}
