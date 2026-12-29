// The parts of X that the static snapshots lack: a live composer and the reply dialog.
// Loaded into the page like X's own code — by tests/e2e and tests/reply-flow.test.mjs.
(() => {
  // X's composer (Draft.js) in miniature: the text lives in its own model and the DOM is
  // drawn from it. Paste is the way in. Nodes changed behind its back mark it broken: the
  // real editor crashes on them at the next render ("Failed to execute 'removeChild'").
  function mountEditor(box) {
    const editor = { text: '', broken: false };
    const foreign = new MutationObserver(() => {
      editor.broken = true;
    });
    const draw = () => {
      if (foreign.takeRecords().length) editor.broken = true;
      foreign.disconnect();
      box.replaceChildren(
        ...editor.text.split('\n').map(line => {
          const block = document.createElement('div');
          block.dataset.block = 'true';
          block.append(line || document.createElement('br'));
          return block;
        }),
      );
      foreign.observe(box, { childList: true, characterData: true, subtree: true });
    };
    box.addEventListener('paste', e => {
      e.preventDefault();
      editor.text += e.clipboardData.getData('text/plain');
      draw();
    });
    draw();
    box.editor = editor;
    return editor;
  }

  // The reply button changes the URL and, a moment later, opens a dialog over the page: the
  // post (without its buttons) and a composer under it.
  function openDialogOnReply() {
    document.addEventListener('click', e => {
      const post = e.target.closest('[data-testid="reply"]')?.closest('article');
      if (!post) return;
      history.pushState({}, '', '/compose/post');
      setTimeout(() => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.innerHTML = `
          <article role="article" data-testid="tweet"></article>
          <div contenteditable="true" role="textbox" aria-label="Post text"
            data-testid="tweetTextarea_0" tabindex="0"></div>`;
        const copy = sel => post.querySelector(`[data-testid="${sel}"]`).cloneNode(true);
        dialog.querySelector('article').append(copy('User-Name'), copy('tweetText'));
        document.body.append(dialog);
        const box = dialog.querySelector('[role="textbox"]');
        mountEditor(box);
        box.focus();
      }, 200);
    });
  }

  window.XStub = { mountEditor, openDialogOnReply };
})();
