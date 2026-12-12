# Two-window IDE live test: prompts

Window A opens `C:\Tareque Files\HiveLink-Test-A` (Ada, server `hivelink-ada`). Window B opens `C:\Tareque Files\HiveLink-Test-B` (Bo, server `hivelink-bo`). Use the lowest model and effort available. Click Allow when Antigravity asks to run a HiveLink MCP tool.

1. Window A, new conversation:

   Using only the hivelink-ada MCP server, call get_room_status, then call publish_decision with title "IDs are strings" and body "userId is a string everywhere. NONCE-IDE-A1". I approve publishing exactly this text. Reply only with roomId, identity.sessionId and the returned revision. Do nothing else: no files, no commands.

2. Window B, new conversation:

   First, before using any tool, answer YES or NO: does your context already contain a HiveLink update mentioning NONCE-IDE-A1? If YES, quote that line. Then, using only the hivelink-bo MCP server, call get_room_status, then call send_message with body "Bo ack, backend will use string userId. NONCE-IDE-B1". I approve sending exactly this text. Reply only with the YES/NO answer, identity.sessionId and the returned revision. Do nothing else: no files, no commands.

3. Window A, same conversation as step 1 (wait at least 20 seconds after step 2):

   First, before using any tool, answer YES or NO: does your context now contain a HiveLink update mentioning NONCE-IDE-B1? If YES, quote that line. Then, using only the hivelink-ada MCP server, call read_messages with since_revision 1 and list each item as revision, author.sessionId, body. Do nothing else: no files, no commands.
