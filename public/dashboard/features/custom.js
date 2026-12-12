// Custom chat commands tab. Mods can also use !addcom / !editcom / !delcom in chat.
(() => {
  const H = window.Hub;
  let root;
  let cmds = [];

  function render() {
    const box = root.querySelector("#cc-list");
    if (!cmds.length) {
      box.innerHTML = `<p class="muted">No custom commands yet. Add one above, or have a mod type <code>!addcom !discord Join the Discord: link</code> in chat.</p>`;
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Command</th><th>Bot says</th><th>Who</th><th>Cooldown</th><th>Used</th><th></th></tr></thead>
      <tbody>${cmds.map((c) => `
        <tr class="${c.enabled ? "" : "muted"}">
          <td><b>!${H.esc(c.name)}</b>${c.enabled ? "" : " (off)"}</td>
          <td>${H.esc(c.response)}</td>
          <td>${c.mod_only ? "Mods" : "Everyone"}</td>
          <td>${c.cooldown_seconds}s</td>
          <td>${H.fmt(c.uses)}</td>
          <td class="row tight"><button class="small ghost" data-cc-edit="${H.esc(c.name)}">Edit</button>
            <button class="small ghost danger" data-cc-del="${H.esc(c.name)}">Delete</button></td>
        </tr>`).join("")}</tbody></table></div>`;
  }

  function fill(c) {
    const f = root.querySelector("#cc-form");
    f.original.value = c ? c.name : "";
    f.name.value = c ? c.name : "";
    f.response.value = c ? c.response : "";
    f.mod_only.checked = c ? c.mod_only : false;
    f.enabled.checked = c ? c.enabled : true;
    f.cooldown_seconds.value = c ? c.cooldown_seconds : 5;
    root.querySelector("#cc-save").textContent = c ? `Save !${c.name}` : "Add command";
    root.querySelector("#cc-cancel").classList.toggle("hidden", !c);
  }

  async function load() {
    try {
      cmds = (await H.api("/api/f/custom/list")).commands || [];
      render();
    } catch (e) {
      H.toast(e.message, true);
    }
  }

  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card">
          <h2>Custom command</h2>
          <form id="cc-form" autocomplete="off">
            <input type="hidden" name="original" />
            <label>Command <input name="name" maxlength="31" placeholder="!discord" required /></label>
            <label>Bot says <textarea name="response" maxlength="450" rows="3" required placeholder="Join the Discord: discord.gg/..."></textarea></label>
            <p class="muted">You can use {user}, {touser}, {count}, {points} and {args}.</p>
            <label>Cooldown (seconds) <input name="cooldown_seconds" type="number" min="0" max="3600" value="5" /></label>
            <label class="check"><input type="checkbox" name="mod_only" /> Mods only</label>
            <label class="check"><input type="checkbox" name="enabled" checked /> On</label>
            <div class="row">
              <button type="submit" id="cc-save">Add command</button>
              <button type="button" class="ghost hidden" id="cc-cancel">Cancel</button>
            </div>
          </form>
        </div>
        <div class="card">
          <h2>Mods in chat</h2>
          <p><code>!addcom !name what the bot says</code></p>
          <p><code>!editcom !name new text</code></p>
          <p><code>!delcom !name</code></p>
          <p class="muted">Only mods and you can use these. Built-in commands and TTS voices can't be replaced.</p>
        </div>
        <div class="card wide"><h2>Your commands</h2><div id="cc-list"><p class="muted">Loading…</p></div></div>
      </div>`;
    const f = section.querySelector("#cc-form");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await H.api("/api/f/custom/save", {
          method: "POST",
          body: JSON.stringify({
            original: f.original.value || null,
            name: f.name.value,
            response: f.response.value,
            cooldown_seconds: Number(f.cooldown_seconds.value),
            mod_only: f.mod_only.checked,
            enabled: f.enabled.checked,
          }),
        });
        cmds = r.commands || [];
        render();
        H.toast("Saved");
        fill(null);
      } catch (err) {
        H.toast(err.message, true);
      }
    });
    section.querySelector("#cc-cancel").addEventListener("click", () => fill(null));
    section.querySelector("#cc-list").addEventListener("click", async (e) => {
      const edit = e.target.closest("[data-cc-edit]");
      const del = e.target.closest("[data-cc-del]");
      if (edit) {
        fill(cmds.find((c) => c.name === edit.dataset.ccEdit));
        f.scrollIntoView({ behavior: "smooth" });
      }
      if (del && confirm(`Delete !${del.dataset.ccDel}?`)) {
        try {
          cmds = (await H.api("/api/f/custom/delete", { method: "POST", body: JSON.stringify({ name: del.dataset.ccDel }) })).commands || [];
          render();
          H.toast("Deleted");
        } catch (err) {
          H.toast(err.message, true);
        }
      }
    });
  }

  H.registerTab({ id: "custom", title: "Commands", init, show: load, hide() {} });
})();
