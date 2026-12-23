/** The receipt tool as one package that needs no installation. */
export const TOOL = 'https://johnson-durui.github.io/ApexCluster/receipt.tgz';

/** The setting that makes an agent ask for the receipt before it stops. Claude Code and Codex read the same block. */
export function hookSettings(agent: string, checks: string[]): string {
  const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
  const command = [`npx --yes ${TOOL} hook --by ${quoted(agent)}`, ...checks.map(check => `--check ${quoted(check)}`)].join(' ');
  return JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', timeout: 1800, command }] }] } }, null, 2);
}
