const button = document.getElementById("toggle");
const status = document.getElementById("status");

async function render() {
  const state = await chrome.runtime.sendMessage({ type: "status" });
  button.textContent = state.enabled ? "Остановить" : "Включить";
  button.className = state.enabled ? "stop" : "";
  status.textContent = `Сегодня обработано: ${state.attempted}; в очереди: ${state.queued}`;
}

button.addEventListener("click", async () => {
  const state = await chrome.runtime.sendMessage({ type: "status" });
  await chrome.runtime.sendMessage({ type: "toggle", enabled: !state.enabled });
  await render();
});

render();
