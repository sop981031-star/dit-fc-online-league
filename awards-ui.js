'use strict';
window.DFLAwardsUI = (() => {
  const cdn = 'https://fo4.dn.nexoncdn.co.kr/live/externalAssets/common/';
  let detailId = 0;

  function node(tag, className = '', text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function heading(title, subtitle) {
    const head = node('header', 'dfl-awards-heading');
    head.append(node('h4', '', title), node('p', 'dfl-awards-subtitle', subtitle));
    return head;
  }

  function portrait(card) {
    const image = node('img', 'dfl-awards-face');
    image.alt = '';
    image.src = cdn + 'playersAction/p' + card + '.png';
    image.onerror = () => {
      image.onerror = () => image.remove();
      image.src = cdn + 'players/p' + card + '.png';
    };
    return image;
  }

  function leader(label, entries, trophy) {
    const banner = node('div', 'dfl-awards-hero v15-art v15-award');
    const group = node('div', 'dfl-awards-leaders');
    group.append(node('small', 'dfl-awards-leader-label', label));
    for (const {identity, value, photo} of entries) {
      const row = node('div', 'dfl-awards-leader-row');
      const name = node('div', 'dfl-awards-leader-name');
      if (photo) name.append(photo);
      name.append(identity);
      row.append(name);
      if (value != null) row.append(node('strong', 'dfl-awards-leader-value', value));
      group.append(row);
    }
    const image = node('img', 'dfl-awards-trophy');
    image.alt = '';
    image.src = trophy;
    banner.append(group, image);
    return banner;
  }

  function table(label, columns, entries) {
    const result = node('table', 'dfl-awards-table');
    result.setAttribute('aria-label', label);
    const header = result.createTHead().insertRow();
    for (const title of columns) {
      const th = node('th', '', title);
      th.scope = 'col';
      header.append(th);
    }
    const body = result.createTBody();
    for (const {rank, identity, value, detail, detailLabel} of entries) {
      const row = body.insertRow();
      row.insertCell().textContent = rank;
      row.insertCell().append(identity);
      const score = row.insertCell();
      if (!detail) {
        score.textContent = value;
        continue;
      }
      row.className = 'dfl-awards-expandable';
      const button = node('button', 'dfl-awards-toggle', value);
      button.type = 'button';
      button.setAttribute('aria-label', detailLabel + ' · ' + value + ' · 상세 기록');
      const detailRow = body.insertRow();
      detailRow.className = 'dfl-awards-detail';
      detailRow.hidden = true;
      detailRow.id = 'dfl-awards-detail-' + ++detailId;
      const cell = detailRow.insertCell();
      cell.colSpan = columns.length;
      cell.append(detail);
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', detailRow.id);
      const toggle = () => {
        detailRow.hidden = !detailRow.hidden;
        button.setAttribute('aria-expanded', String(!detailRow.hidden));
      };
      button.onclick = toggle;
      row.onclick = event => {
        if (!event.target.closest('a,button')) toggle();
      };
      score.append(button);
    }
    return result;
  }

  return {heading, portrait, leader, table};
})();
