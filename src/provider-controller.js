'use strict';

// Official sign-in belongs to each companion extension, not to this panel.
// The IDs below are never supplied by a workspace or webview.
const subscriptions = {
  codex: { label: 'Codex', extension: 'openai.chatgpt', palette: 'Codex' },
  claude: { label: 'Claude Code', extension: 'anthropic.claude-code', palette: 'Claude Code' },
  gemini: { label: 'Gemini Code Assist', extension: 'Google.geminicodeassist', palette: 'Gemini Code Assist' },
};

function providerController(vscode) {
  async function openSubscription(id) {
    if (!Object.hasOwn(subscriptions, id)) return;
    const provider = subscriptions[id];
    if (vscode.extensions.getExtension(provider.extension)) {
      await vscode.commands.executeCommand('workbench.action.quickOpen', '>' + provider.palette + ': ');
    } else {
      await vscode.commands.executeCommand('workbench.extensions.search', '@id:' + provider.extension);
    }
  }
  return { openSubscription, openApiSettings: () => vscode.commands.executeCommand('workbench.action.chat.manage') };
}

module.exports = { providerController };
