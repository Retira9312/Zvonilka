(() => {
  const displayNameInput = document.getElementById("displayName");
  const roomIdInput = document.getElementById("roomId");
  const joinBtn = document.getElementById("joinBtn");
  const leaveBtn = document.getElementById("leaveBtn");
  const muteBtn = document.getElementById("muteBtn");
  const wsStatusDot = document.getElementById("wsStatusDot");
  const wsStatusText = document.getElementById("wsStatusText");
  const selfLabel = document.getElementById("selfLabel");
  const roomLabel = document.getElementById("roomLabel");
  const connectionsCountEl = document.getElementById("connectionsCount");
  const peersList = document.getElementById("peersList");
  const logEl = document.getElementById("log");
  const audioContainer = document.getElementById("audioContainer");

  let ws = null;
  let clientId = null;
  let roomId = null;
  let joined = false;
  let localStream = null;
  let isMuted = false;
  const peers = new Map(); // peerId -> { pc, audioEl, displayName }

  function log(message, type = "default") {
    const entry = document.createElement("div");
    entry.className =
      "log-entry" +
      (type === "error"
        ? " log-entry--error"
        : type === "system"
        ? " log-entry--system"
        : "");
    const time = document.createElement("time");
    const now = new Date();
    time.textContent = now.toLocaleTimeString("ru-RU", { hour12: false });
    entry.appendChild(time);
    const text = document.createElement("span");
    text.textContent = " " + message;
    entry.appendChild(text);
    logEl.appendChild(entry);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setWsStatus(connected) {
    wsStatusDot.classList.toggle("status-dot--connected", connected);
    wsStatusDot.classList.toggle("status-dot--disconnected", !connected);
    wsStatusText.textContent = connected
      ? "WebSocket: онлайн"
      : "WebSocket: оффлайн";
  }

  async function ensureLocalStream() {
    if (localStream) return localStream;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false
      });
      localStream = stream;
      return stream;
    } catch (err) {
      log(
        "Не удалось получить доступ к микрофону. Разрешите доступ в настройках браузера.",
        "error"
      );
      throw err;
    }
  }

  function updatePeersList() {
    peersList.innerHTML = "";
    for (const [peerId, peer] of peers.entries()) {
      const li = document.createElement("li");
      const nameSpan = document.createElement("span");
      nameSpan.className = "peer-name";
      nameSpan.textContent = peer.displayName || "Гость";
      const idSpan = document.createElement("span");
      idSpan.className = "peer-id";
      idSpan.textContent = peerId.slice(0, 6) + "…";
      li.appendChild(nameSpan);
      li.appendChild(idSpan);
      peersList.appendChild(li);
    }
    connectionsCountEl.textContent = String(peers.size);
  }

  function createPeerConnection(peerId, isInitiator, remoteDisplayName) {
    if (peers.has(peerId)) return peers.get(peerId).pc;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });

    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    audioContainer.appendChild(audioEl);

    peers.set(peerId, {
      pc,
      audioEl,
      displayName: remoteDisplayName || "Гость"
    });
    updatePeersList();

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      audioEl.srcObject = stream;
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "signal",
            roomId,
            to: peerId,
            from: clientId,
            signal: { type: "candidate", candidate: event.candidate }
          })
        );
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        removePeer(peerId);
      }
    };

    ensureLocalStream()
      .then((stream) => {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      })
      .catch(() => {});

    if (isInitiator) {
      ensureLocalStream()
        .then(async () => {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "signal",
                roomId,
                to: peerId,
                from: clientId,
                signal: { type: "offer", sdp: offer }
              })
            );
          }
        })
        .catch((err) => {
          console.error(err);
        });
    }

    return pc;
  }

  function removePeer(peerId) {
    const peer = peers.get(peerId);
    if (!peer) return;
    try {
      peer.pc.close();
    } catch (_) {}
    if (peer.audioEl && peer.audioEl.parentNode) {
      peer.audioEl.srcObject = null;
      peer.audioEl.parentNode.removeChild(peer.audioEl);
    }
    peers.delete(peerId);
    updatePeersList();
    log("Участник вышел: " + peerId.slice(0, 6) + "…", "system");
  }

  function leaveRoom() {
    joined = false;
    roomLabel.textContent = "—";
    selfLabel.textContent = "не в комнате";
    roomId = null;
    clientId = null;
    joinBtn.disabled = false;
    leaveBtn.disabled = true;
    muteBtn.disabled = true;

    for (const peerId of Array.from(peers.keys())) {
      removePeer(peerId);
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    isMuted = false;
    muteBtn.textContent = "Отключить микрофон";
  }

  function connectWebSocket() {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}`;

    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      setWsStatus(true);
      log("Подключено к WebSocket-серверу.", "system");
    };

    ws.onclose = () => {
      setWsStatus(false);
      log("Соединение с WebSocket закрыто.", "error");
      leaveRoom();
      setTimeout(() => {
        connectWebSocket();
      }, 2000);
    };

    ws.onerror = () => {
      setWsStatus(false);
      log("Ошибка WebSocket.", "error");
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      const { type } = msg;

      if (type === "joined") {
        clientId = msg.clientId;
        roomId = msg.roomId;
        joined = true;
        roomLabel.textContent = roomId;
        selfLabel.textContent =
          (displayNameInput.value.trim() || "Гость") +
          ` (${clientId.slice(0, 6)}…)`;
        joinBtn.disabled = true;
        leaveBtn.disabled = false;
        muteBtn.disabled = false;

        log(
          `Вы в комнате "${roomId}". Участников: ${msg.peers.length}.`,
          "system"
        );

        for (const peer of msg.peers) {
          const pc = createPeerConnection(
            peer.clientId,
            true,
            peer.displayName
          );
          if (pc) {
            log(
              `Устанавливаю соединение с участником ${peer.displayName} (${peer.clientId.slice(
                0,
                6
              )}…)`,
              "system"
            );
          }
        }
      }

      if (type === "peer-joined") {
        const { clientId: newPeerId, displayName } = msg;
        createPeerConnection(newPeerId, false, displayName);
        updatePeersList();
        log(
          `В комнату вошёл: ${displayName || "Гость"} (${newPeerId.slice(
            0,
            6
          )}…)`,
          "system"
        );
      }

      if (type === "peer-left") {
        removePeer(msg.clientId);
      }

      if (type === "signal") {
        const { from, signal } = msg;
        if (!joined) return;

        const { type: signalType } = signal;
        let pc = peers.get(from)?.pc;
        if (!pc) {
          pc = createPeerConnection(from, false);
        }

        if (signalType === "offer") {
          await ensureLocalStream();
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "signal",
                roomId,
                to: from,
                from: clientId,
                signal: { type: "answer", sdp: answer }
              })
            );
          }
        } else if (signalType === "answer") {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        } else if (signalType === "candidate") {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
          } catch (err) {
            console.error("Error adding ICE candidate", err);
          }
        }
      }

      if (type === "error") {
        log("Ошибка сервера: " + msg.message, "error");
      }
    };
  }

  joinBtn.addEventListener("click", async () => {
    const room = roomIdInput.value.trim();
    if (!room) {
      log("Введите ID комнаты.", "error");
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      log(
        "Ваш браузер не поддерживает WebRTC/getUserMedia. Используйте современный Chrome/Firefox/Edge.",
        "error"
      );
      return;
    }

    try {
      await ensureLocalStream();
    } catch {
      return;
    }

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      log("Жду подключения WebSocket, попробуйте ещё раз через пару секунд.", "error");
      return;
    }

    ws.send(
      JSON.stringify({
        type: "join",
        roomId: room,
        displayName: displayNameInput.value.trim() || "Гость"
      })
    );
  });

  leaveBtn.addEventListener("click", () => {
    if (!joined) return;
    leaveRoom();
  });

  muteBtn.addEventListener("click", () => {
    if (!localStream) return;
    isMuted = !isMuted;
    localStream.getAudioTracks().forEach((t) => {
      t.enabled = !isMuted;
    });
    muteBtn.textContent = isMuted
      ? "Включить микрофон"
      : "Отключить микрофон";
    log(isMuted ? "Микрофон отключён." : "Микрофон включён.", "system");
  });

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    log(
      "Ваш браузер не поддерживает WebRTC/audio getUserMedia. Используйте современный Chrome/Firefox/Edge.",
      "error"
    );
    joinBtn.disabled = true;
  }

  setWsStatus(false);
  log("Подключаюсь к WebSocket-серверу…", "system");
  connectWebSocket();
})();

