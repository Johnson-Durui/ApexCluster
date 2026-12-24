// The options that the runners use, as the help texts of Claude Code 2.1.292 and Codex 0.167 give them (the two *-file
// ones and the settings behind -c from the documentation). A stand-in turns away everything else with the words of the
// real program, so that a misspelled flag does not only show on the computer of a person.
//
// 0: no value. 1: any value. 'many': values up to the next option. A list: one of these.
const CLAUDE = {
  '-p': 0, '--verbose': 0, '--safe-mode': 0, '--restricted': 0, '--strict-mcp-config': 0, '--no-session-persistence': 0,
  '--output-format': ['text', 'json', 'stream-json'], '--effort': ['low', 'medium', 'high', 'xhigh', 'max'],
  '--permission-mode': ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'], '--permission-prompts': ['host', 'none'],
  '--model': 1, '--settings': 1, '--json-schema': 1, '--system-prompt-file': 1, '--append-system-prompt-file': 1,
  '--tools': 'many', '--allowedTools': 'many', '--disallowedTools': 'many',
};
const CODEX = {
  '--json': 0, '--strict-config': 0, '--ephemeral': 0, '--skip-git-repo-check': 0, '--ignore-user-config': 0, '--ignore-rules': 0,
  '-m': 1, '-c': 1, '--output-schema': 1, '--sandbox': ['read-only', 'workspace-write', 'danger-full-access'], '--color': ['always', 'never', 'auto'],
  '--enable': 1, '--disable': 1,
};
const FEATURES = [
  'apps', 'plugins', 'hooks', 'multi_agent', 'skill_search', 'browser_use', 'computer_use', 'image_generation', 'in_app_browser',
  'prefer_mxc', 'skip_host_skill_discovery',
];
const SETTINGS = {
  model_reasoning_effort: ['low', 'medium', 'high', 'xhigh', 'max'], web_search: ['disabled', 'cached', 'indexed', 'live'],
  'sandbox_workspace_write.network_access': ['true', 'false'], 'shell_environment_policy.ignore_default_excludes': ['true', 'false'],
  'windows.sandbox': ['mxc', 'elevated', 'unelevated'],
};

function refuse(words, code) {
  process.stderr.write(`${words}\n`);
  process.exit(code);
}

export function claudeOptions(argv) {
  for (let at = 0; at < argv.length; at++) {
    const kind = CLAUDE[argv[at]];
    if (kind === undefined) refuse(argv[at].startsWith('-') ? `error: unknown option '${argv[at]}'` : `a prompt on the command line: ${argv[at]}`, 1);
    if (Array.isArray(kind) && !kind.includes(argv[at + 1])) refuse(`error: option '${argv[at]}' argument '${argv[at + 1]}' is invalid. Allowed choices are ${kind.join(', ')}.`, 1);
    if (kind === 'many') while (at + 1 < argv.length && !argv[at + 1].startsWith('-')) at++;
    else if (kind) at++;
  }
}

export function codexOptions([command, ...argv]) {
  if (command !== 'exec' || argv.pop() !== '-') refuse('not `codex exec ... -`', 2);
  for (let at = 0; at < argv.length; at++) {
    const [option, value] = argv.slice(at, at + 2);
    const kind = CODEX[option];
    if (kind === undefined) refuse(`error: unexpected argument '${option}' found`, 2);
    if (Array.isArray(kind) && !kind.includes(value)) refuse(`error: invalid value '${value}' for '${option}'`, 2);
    if (/^--(en|dis)able$/.test(option) && !FEATURES.includes(value)) refuse(`Error: Unknown feature flag: ${value}`, 1);
    if (option === '-c') {
      const [, key, set] = /^([^=]+)=(.*)$/.exec(value) ?? [];
      if (!SETTINGS[key]) refuse(`unknown configuration field \`${key}\` in -c/--config override`, 1);
      if (!SETTINGS[key].includes(set)) refuse(`Error loading config.toml: unknown variant \`${set}\` in \`${key}\``, 1);
    }
    if (kind) at++;
  }
}
