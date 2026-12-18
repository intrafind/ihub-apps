# draw.io 1.1.0

- **Server URL** is a setting now. Keep `https://mcp.draw.io/mcp` for the public server, or enter the address of your own draw.io MCP server (`jgraph/drawio-mcp`).
- **Service account** sign-in sends a token as `Authorization: Bearer <token>`, for a server started with `AUTH_TOKEN`.
- Installations move to 1.1.0 without a migration. They keep the public server and no sign-in, and the tool ids stay the same.
