const http = require("http");
const path = require("path");
const express = require("express");
const WebSocket = require("ws");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// rooms: roomId -> Map(clientId -> { ws, displayName })
const rooms = new Map();

function generateClientId() {
  return (
    Math.random().toString(36).slice(2, 10) +
    Math.random().toString(36).slice(2, 10)
  );
}

function send(ws, payload) {
  try {
    ws.send(JSON.stringify(payload));
  } catch (_) {
    // ignore
  }
}

function broadcastToRoom(roomId, payload, exceptClientId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  for (const [clientId, client] of room.entries()) {
    if (clientId === exceptClientId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      send(client.ws, payload);
    }
  }
}

wss.on("connection", (ws) => {
  let currentRoomId = null;
  let currentClientId = null;

  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    const { type } = msg;

    if (type === "join") {
      const { roomId, displayName } = msg;
      if (!roomId) {
        send(ws, { type: "error", message: "roomId is required" });
        return;
      }

      currentRoomId = String(roomId);
      currentClientId = generateClientId();

      if (!rooms.has(currentRoomId)) {
        rooms.set(currentRoomId, new Map());
      }
      const room = rooms.get(currentRoomId);

      const peers = Array.from(room.entries()).map(([clientId, client]) => ({
        clientId,
        displayName: client.displayName || "Гость"
      }));

      room.set(currentClientId, { ws, displayName: displayName || "Гость" });

      send(ws, {
        type: "joined",
        roomId: currentRoomId,
        clientId: currentClientId,
        peers
      });

      broadcastToRoom(
        currentRoomId,
        {
          type: "peer-joined",
          roomId: currentRoomId,
          clientId: currentClientId,
          displayName: displayName || "Гость"
        },
        currentClientId
      );
    }

    if (type === "signal") {
      const { roomId, to, from, signal } = msg;
      const targetRoomId = roomId || currentRoomId;
      if (!targetRoomId || !to || !signal) return;
      const room = rooms.get(String(targetRoomId));
      if (!room) return;
      const target = room.get(to);
      if (!target || target.ws.readyState !== WebSocket.OPEN) return;

      send(target.ws, {
        type: "signal",
        roomId: targetRoomId,
        from,
        signal
      });
    }
  });

  function cleanup() {
    if (!currentRoomId || !currentClientId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.delete(currentClientId);
    if (room.size === 0) {
      rooms.delete(currentRoomId);
    } else {
      broadcastToRoom(currentRoomId, {
        type: "peer-left",
        roomId: currentRoomId,
        clientId: currentClientId
      });
    }
  }

  ws.on("close", cleanup);
  ws.on("error", cleanup);
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

