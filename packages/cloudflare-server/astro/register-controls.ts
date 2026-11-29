for (const register of document.querySelectorAll<HTMLElement>(
  '[data-register]',
)) {
  const rows = Array.from(
    register.querySelectorAll<HTMLTableRowElement>('[data-transaction-row]'),
  );
  const selection = Array.from(
    register.querySelectorAll<HTMLInputElement>('[data-select-entry]'),
  );
  const selectAll =
    register.querySelector<HTMLInputElement>('[data-select-all]');
  const count = register.querySelector<HTMLOutputElement>(
    '[data-selection-count]',
  );
  const bulkButtons = register.querySelectorAll<HTMLButtonElement>(
    '.register-selection button',
  );
  const table = register.querySelector<HTMLTableElement>(
    '[data-transaction-table]',
  );
  const help = register.querySelector<HTMLElement>('[data-keyboard-help]');
  let active = rows[0]?.cells[1];

  function syncSelection() {
    let selected = 0;
    for (const checkbox of selection) {
      checkbox
        .closest('tr')
        ?.toggleAttribute('data-selected', checkbox.checked);
      if (checkbox.checked) selected++;
    }
    if (selectAll) {
      selectAll.checked = selected === selection.length;
      selectAll.indeterminate = selected > 0 && selected < selection.length;
    }
    if (count) {
      count.value = selected ? `${selected} selected` : 'Select transactions';
    }
    for (const button of bulkButtons) button.disabled = selected === 0;
  }

  if (selectAll) {
    selectAll.hidden = false;
    selectAll.addEventListener('change', () => {
      for (const checkbox of selection) checkbox.checked = selectAll.checked;
      syncSelection();
    });
  }
  for (const checkbox of selection) {
    checkbox.addEventListener('change', syncSelection);
  }
  window.addEventListener('pageshow', syncSelection);
  syncSelection();

  for (const row of rows) {
    for (const cell of row.cells) cell.tabIndex = -1;
  }
  if (active) active.tabIndex = 0;
  table?.addEventListener('focusin', event => {
    const cell = event.target;
    if (
      !(cell instanceof HTMLTableCellElement) ||
      !(cell.parentElement instanceof HTMLTableRowElement) ||
      !rows.includes(cell.parentElement)
    ) {
      return;
    }
    if (active) active.tabIndex = -1;
    active = cell;
    cell.tabIndex = 0;
  });
  if (table && help) {
    help.id = 'register-keyboard-help';
    help.hidden = false;
    table.setAttribute('aria-describedby', help.id);
  }

  table?.addEventListener('keydown', event => {
    const cell = event.target;
    if (
      !(cell instanceof HTMLTableCellElement) ||
      !(cell.parentElement instanceof HTMLTableRowElement) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }

    const row = cell.parentElement;
    const rowIndex = rows.indexOf(row);
    if (rowIndex === -1) return;
    const column = cell.cellIndex;
    const candidates = new Map([
      ['ArrowLeft', row.cells[column - 1]],
      ['ArrowRight', row.cells[column + 1]],
      ['ArrowUp', rows[rowIndex - 1]?.cells[column]],
      ['ArrowDown', rows[rowIndex + 1]?.cells[column]],
      ['Home', row.cells[0]],
      ['End', row.cells[row.cells.length - 1]],
    ]);
    if (candidates.has(event.key)) {
      const next = candidates.get(event.key);
      event.preventDefault();
      if (!next) return;
      if (active) active.tabIndex = -1;
      active = next;
      next.tabIndex = 0;
      next.focus();
    } else if (event.key === 'Enter') {
      const edit = row.querySelector<HTMLAnchorElement>('.date-edit');
      if (!edit) return;
      event.preventDefault();
      edit.click();
    } else if (event.key === ' ' && column === 0) {
      const checkbox = cell.querySelector<HTMLInputElement>(
        '[data-select-entry]',
      );
      if (!checkbox) return;
      event.preventDefault();
      checkbox.click();
    }
  });

  const editor = register.querySelector<HTMLFormElement>('.inline-editor form');
  editor?.querySelector<HTMLInputElement>('input[name="date"]')?.focus();
  editor?.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    editor.querySelector<HTMLAnchorElement>('.entry-actions a')?.click();
  });
}
