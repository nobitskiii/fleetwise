// The Assistant chat box: people ask about vehicle care, and answers come from saved documents.
(() => {
  const list = document.getElementById("assistantMessages");
  const form = document.getElementById("assistantForm");
  const box = document.getElementById("assistantQuestion");
  const send = form.querySelector("button");
  const pdfReader = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.7.284/legacy/build/";
  let previous = "";
  let busy = false;

  function addMessage(html, mine = false) {
    document.getElementById("assistantStart").classList.add("hidden");
    const item = document.createElement("div");
    item.className = "station-chat-message" + (mine ? " outgoing" : "");
    item.innerHTML = html;
    list.append(item);
    // Show the start of a long answer instead of its end.
    list.scrollTop = item.offsetTop - 12;
    return item;
  }

  function answerHtml(reply) {
    const sources = reply.sources.map((source) => {
      const link = /^https:\/\//.test(source.url || "") ? `<a href="${esc(source.url)}" target="_blank" rel="noopener">Open website</a>` : "";
      return `<details class="assistant-source"${reply.openSources ? " open" : ""}><summary>Source: ${esc(source.title)}${source.page ? `, page ${Number(source.page)}` : ""}</summary><blockquote>${esc(source.text)}</blockquote>${link}</details>`;
    }).join("");
    const report = role === "station" ? '<button type="button" class="btn secondary assistant-report" data-assistant-report>Create report</button>' : "";
    return `<p>${esc(reply.answer)}</p>${sources}${report}`;
  }

  async function ask(question) {
    if (busy || !question) return;
    if (!FleetwiseServer.online) return toast("The assistant works on the Fleetwise website only.");
    busy = send.disabled = true;
    box.value = "";
    addMessage(`<p>${esc(question)}</p>`, true);
    const waiting = addMessage("<p>Searching the documents…</p>");
    try {
      const reply = await FleetwiseServer.ask(question, previous);
      previous = question;
      waiting.innerHTML = answerHtml(reply);
    } catch (error) {
      waiting.innerHTML = `<p>${esc(error.status ? error.message : "The server could not be reached. Try again.")}</p>`;
      if (!box.value) box.value = question;
    }
    list.scrollTop = waiting.offsetTop - 12;
    busy = send.disabled = false;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(box.value.trim());
  });
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  document.getElementById("assistantPanel").addEventListener("click", (event) => {
    const example = event.target.closest("[data-assistant-example]");
    if (example) ask(example.textContent);
    if (event.target.closest("[data-assistant-report]")) {
      closeAssistant();
      nav("report");
    }
  });

  // ---- Opening and closing ----

  const panel = document.getElementById("assistantPanel");
  const launcher = document.getElementById("assistantToggle");
  function close() {
    closeAssistant();
    launcher.focus({ preventScroll: true });
  }
  launcher.addEventListener("click", () => {
    if (!panel.classList.contains("hidden")) return close();
    if (isAdminChatOpen()) setAdminChatOpen(false);
    if (isStationInboxOpen()) setStationInboxOpen(false);
    panel.classList.remove("hidden");
    launcher.setAttribute("aria-expanded", "true");
    document.getElementById("assistantClose").focus({ preventScroll: true });
  });
  document.getElementById("assistantClose").addEventListener("click", close);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  // ---- Documents (administrator only) ----

  // Read the words on each PDF page in this browser. The file itself is not uploaded.
  async function readPdf(file, showProgress) {
    const pdf = await import(pdfReader + "pdf.min.mjs");
    pdf.GlobalWorkerOptions.workerSrc = pdfReader + "pdf.worker.min.mjs";
    const task = pdf.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false });
    try {
      const book = await task.promise;
      const pages = [];
      for (let number = 1; number <= book.numPages; number++) {
        showProgress(`Reading page ${number} of ${book.numPages}…`);
        const page = await book.getPage(number);
        const { items } = await page.getTextContent();
        pages.push({ page: number, text: items.map((item) => (item.str || "") + (item.hasEOL ? "\n" : " ")).join("") });
        page.cleanup();
      }
      return pages;
    } finally {
      task.destroy();
    }
  }

  function openAddDocument() {
    modal("Add document", "", `<form id="documentForm" class="form"><div class="field"><label>Vehicle manual or guide (PDF or text file)</label><input name="file" type="file" required accept=".pdf,.txt,application/pdf,text/plain"></div><br><div class="field"><label>Name</label><input name="title" required maxlength="100" placeholder="e.g. Toyota Hilux manual"></div><p id="documentStatus" class="muted-note" role="status">Do not add confidential files.</p><div class="form-actions"><button type="button" class="btn secondary" data-back>Cancel</button><button class="btn primary">Add document</button></div></form>`);
    const documentForm = document.getElementById("documentForm");
    const { file, title } = documentForm.elements;
    documentForm.querySelector("[data-back]").onclick = openDocuments;
    file.onchange = () => { if (!title.value && file.files[0]) title.value = file.files[0].name.replace(/\.[^.]+$/, "").slice(0, 100); };
    documentForm.onsubmit = async (event) => {
      event.preventDefault();
      const chosen = file.files[0];
      const status = document.getElementById("documentStatus");
      const button = documentForm.querySelector(".primary");
      button.disabled = true;
      try {
        let pages;
        try {
          const isPdf = chosen.type === "application/pdf" || /\.pdf$/i.test(chosen.name);
          pages = isPdf ? await readPdf(chosen, (text) => {
            if (!documentForm.isConnected) throw new Error("closed");
            status.textContent = text;
          }) : [{ page: null, text: await chosen.text() }];
        } catch (error) {
          console.error(error);
          throw new Error("That file could not be read. It may be locked or damaged.");
        }
        if (!documentForm.isConnected) return;
        status.textContent = "Saving…";
        await FleetwiseServer.addDocument(title.value.trim(), pages);
        toast("Document added.");
        if (documentForm.isConnected) openDocuments();
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    };
  }

  async function openDocuments() {
    if (role !== "admin") return;
    if (!FleetwiseServer.online) return toast("The assistant works on the Fleetwise website only.");
    modal("Documents", "The assistant answers only from these.", '<div class="form"><div id="documentList" class="assistant-documents">Loading…</div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Done</button><button type="button" class="btn primary" id="addDocument">Add document</button></div></div>');
    const holder = document.getElementById("documentList");
    document.getElementById("addDocument").onclick = openAddDocument;
    try {
      const documents = await FleetwiseServer.documents();
      holder.innerHTML = documents.map((item, index) => `<div><span>${esc(item.title)}</span>${item.builtIn ? '<small class="muted-note">Built in</small>' : `<button type="button" class="btn danger" data-delete="${index}">Delete</button>`}</div>`).join("");
      holder.querySelectorAll("[data-delete]").forEach((button) => button.addEventListener("click", async () => {
        const item = documents[button.dataset.delete];
        if (!confirm(`Delete “${item.title}”?`)) return;
        try {
          await FleetwiseServer.deleteDocument(item.id);
          toast("Document deleted.");
        } catch (error) {
          toast(error.message);
        }
        if (holder.isConnected) openDocuments();
      }));
    } catch (error) {
      holder.textContent = error.message;
    }
  }
  document.getElementById("assistantDocuments").onclick = openDocuments;
})();
