# ShivanshAI ChatGPT plan helper

This local Node.js helper lets the ShivanshAI Chrome extension use an eligible user's ChatGPT plan through OpenAI's supported Sign in with ChatGPT flow.

## Requirements

- Node.js 20 or newer
- The ShivanshAI unpacked Chrome extension, whose ID is `ecncbclapbopmaielaeiinoodabljfem`
- A ChatGPT account that is eligible for plan usage in connected apps

## Start

### Double-click setup (Mac and Windows)

1. Extract the extension ZIP and open its `chatgpt-helper` folder.
2. On Mac, double-click **Start ChatGPT Helper.command**. On Windows, double-click **Start ChatGPT Helper.bat**.
3. If Node.js is missing or outdated, the launcher opens its official download page. Install Node.js LTS, then open the launcher again.
4. Keep the helper window open. In the extension, enable **Agent mode** and select **Continue with ChatGPT**.

Start the launcher again whenever you restart your computer. Close its window to stop the helper.

### Terminal setup

Keep this terminal window open while using the ChatGPT plan:

```bash
node chatgpt-helper/server.mjs
```

If `node` is not found, install Node.js 20 or newer, then run the command again from the extracted ShivanshAI extension folder. The helper listens only on `127.0.0.1:1455`.

In the extension, open Agent mode and select **Continue with ChatGPT**. Review and approve OpenAI's sign-in and plan-usage permission. Return to the side panel; choose **Use ChatGPT plan** and a model. You can manage the app's allowance from ChatGPT Settings → Usage.

## Local data and security

- OAuth credentials are stored outside Chrome under `~/.config/shivanshai-chatgpt/`, with owner-only file permissions where supported by the operating system.
- The helper binds to loopback, accepts requests only from the signed ShivanshAI extension origin, validates OAuth state, PKCE, the ID-token signature and claims, and requires `chatgpt.tokens.use.direct`.
- Requests use `store: false` and `stream: true`. ChatGPT plan mode sends page context and conversation history directly from the local helper to OpenAI; requests do not go through the ShivanshAI Vercel API.
- Plan usage remains personal to the connected ChatGPT account and subject to OpenAI's app and plan limits. This does not grant the extension access to ChatGPT history or memory.
- Stop the helper with Ctrl-C. Disconnect from the extension to revoke and remove locally stored credentials.

The integration uses the documented Responses API plan-usage flow. OpenAI's current plan-usage preview does not support the native Computer Use tool; ShivanshAI continues to execute its own DOM-based actions.
