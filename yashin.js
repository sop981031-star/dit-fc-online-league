(() => {
  'use strict';

  const trophy = '/assets/yashin-trophy.png';
  const portraits = 'https://fo4.dn.nexoncdn.co.kr/live/externalAssets/common/';
  const missing = '—';
  const metrics = [
    ['games', '출전 경기', value => value ?? missing],
    ['saves', '선방', value => value ?? missing],
    ['goals', '실점', value => value ?? missing],
    ['save_rate', '선방률', value => value == null ? missing : (value * 100).toFixed(1) + '%'],
    ['average', '평균 평점', value => decimal(value)]
  ];
  const coverageNote = '일부 경기 기록 확인 중';
  let request, expires = 0, homeRefreshAt = 0;

  function node(tag, className = '', label) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (label !== undefined) element.textContent = label;
    return element;
  }

  function decimal(value) {
    return value == null ? missing : Number(value).toFixed(2);
  }

  function invalidate() {
    request = null;
    expires = 0;
  }

  function load() {
    if (request && Date.now() < expires) return request;
    expires = Infinity;
    const current = (async () => {
      const {data, error} = await cloudClient.rpc('dfl_s4_yashin');
      if (error || data?.season !== 4) throw Error('야신상 기록 조회 실패');
      return data;
    })().then(data => {
      if (request === current) expires = Date.now() + 30000;
      return data;
    }, error => {
      if (request === current) invalidate();
      throw error;
    });
    request = current;
    return current;
  }

  function portrait(row) {
    const image = node('img', 'dfl-yashin-face');
    const card = row.cards?.[0] || row.person;
    image.alt = '';
    image.loading = 'lazy';
    image.src = portraits + 'playersAction/p' + card + '.png';
    image.onerror = () => {
      image.onerror = () => image.removeAttribute('src');
      image.src = portraits + 'players/p' + card + '.png';
    };
    return image;
  }

  function playerName(row) {
    return window.dflOfficialPlayerName?.(row.cards?.[0] || row.person) || '선수 ' + row.person;
  }

  function identity(row, tag) {
    const name = node('div', 'dfl-yashin-name');
    const owner = node('button', 'dfl-yashin-owner', '참가자 ' + row.owner);
    owner.type = 'button';
    owner.dataset.profile = row.owner;
    name.append(node(tag, '', playerName(row)), owner);
    return name;
  }

  function leader(data) {
    const block = node('div', 'dfl-award-leader v15-art v15-award dfl-yashin-hero');
    const group = node('div', 'dfl-yashin-hero-list');
    const isFinal = data.status === 'final';
    group.append(node('small', '', isFinal ? '시즌 수상자' :
      data.status === 'pending_review' ? '검토 중 잠정 1위' : '현재 1위'));
    for (const row of isFinal ? data.winners : data.players.filter(player => player.place === 1)) {
      const item = node('div', 'dfl-yashin-hero-player');
      item.append(portrait(row), identity(row, 'strong'), node('b', '', decimal(row.score)));
      group.append(item);
    }
    const image = node('img', 'dfl-yashin-trophy');
    image.src = trophy;
    image.alt = '';
    block.append(group, image);
    return block;
  }

  function table(rows, ranked) {
    const result = node('table', 'dfl-award-table dfl-yashin-table' + (ranked ? '' : ' dfl-yashin-unqualified'));
    result.setAttribute('aria-label', ranked ? '야신상 수상 순위' : '최소 출전 조건 미충족 기록');
    const header = result.createTHead().insertRow();
    const labels = ['골키퍼 / 참가자', ...metrics.map(([, label]) => label)];
    if (ranked) {
      labels.unshift('순위');
      labels.push('최종 점수');
    }
    for (const label of labels) {
      const title = node('th', '', label);
      title.scope = 'col';
      header.append(title);
    }
    const body = result.createTBody();
    for (const row of rows) {
      const entry = body.insertRow();
      if (ranked) {
        entry.insertCell().textContent = row.place;
      }
      entry.insertCell().append(identity(row, 'strong'));
      for (const [field, label, display] of metrics) {
        const cell = entry.insertCell();
        const mobileLabel = node('span', 'dfl-yashin-mobile-label', label);
        mobileLabel.setAttribute('aria-hidden', 'true');
        cell.append(mobileLabel, document.createTextNode(display(row[field])));
      }
      if (ranked) {
        entry.insertCell().textContent = decimal(row.score);
      }
    }
    return result;
  }

  function section(root, render, retry = true) {
    const status = node('p', 'v144-note', '골키퍼 기록을 불러오는 중…');
    status.setAttribute('role', 'status');
    root.replaceChildren(status);
    load().then(async data => {
      if (data.players?.length || data.unqualified?.length) {
        await Promise.resolve(window.dflLoadOfficialNames?.()).catch(() => {});
      }
      root.replaceChildren();
      render(data);
    }).catch(() => {
      status.textContent = '골키퍼 기록을 불러오지 못했습니다.';
      root.replaceChildren(status);
      if (retry) {
        const button = node('button', 'v144-btn', '다시 조회');
        button.type = 'button';
        button.onclick = () => section(root, render, retry);
        root.append(button);
      }
    });
  }

  function panel() {
    const card = node('article', 'v144-card v1482-award-content dfl-yashin');
    const heading = node('h4', '', '야신상');
    const body = node('div');
    card.append(heading, body);
    section(body, data => {
      body.append(node('p', 'v144-note', '시즌 4 정규리그 · 최소 ' + data.minimum_games + '경기 출전'));
      if (data.status === 'pending_review') {
        body.append(node('p', 'v144-note', '최종 결과 검토 중'));
      }
      if (data.review?.length) {
        body.append(node('p', 'v144-note', coverageNote));
      }
      if (data.players.length) {
        body.append(leader(data), node('h5', '', '출전 조건 충족'), table(data.players, true));
      } else {
        body.append(node('p', 'v144-note', '아직 최소 출전 조건을 충족한 골키퍼가 없습니다.'));
      }
      if (data.unqualified?.length) {
        body.append(node('h5', '', '최소 출전 조건 미충족'), table(data.unqualified, false));
      }
      body.append(node('p', 'v144-note', data.minimum_games + '경기 미만 출전한 골키퍼는 순위 집계 전입니다.'));
    });
    return card;
  }

  function summary(root, mode, owner) {
    section(root, data => {
      const isFinal = data.status === 'final';
      if (mode === 'career') {
        const winners = isFinal ? data.winners.filter(row => row.owner === owner) : [];
        for (const row of winners) {
          root.append(node('span', 'v125-award-link', '🏆 야신상 · ' + playerName(row)));
        }
        return;
      }
      if (mode === 'profile') {
        const rows = [...data.players, ...(data.unqualified || [])].filter(row => row.owner === owner);
        root.append(node('h3', '', '야신상 기록'));
        for (const row of rows) {
          const position = isFinal && row.place === 1 ? '시즌 수상자' :
            row.place ? (data.status === 'pending_review' ? '잠정 ' : '') + row.place + '위' : '최소 출전 조건 미충족';
          root.append(node('p', 'v144-note', playerName(row) + ' · ' + position + ' · ' +
            row.games + '경기 · 선방 ' + row.saves + ' · 실점 ' + row.goals));
        }
        if (!rows.length) root.append(node('p', 'v144-note', '확인된 골키퍼 기록이 없습니다.'));
        if (data.review?.some(row => row.owner === owner)) root.append(node('p', 'v144-note', coverageNote));
        return;
      }
      root.append(node('strong', '', '야신상'));
      const leaders = isFinal ? data.winners : data.players.filter(row => row.place === 1);
      if (data.status === 'pending_review' || (mode === 'final' && !isFinal)) {
        root.append(node('p', 'v144-note', '최종 결과 검토 중'));
      } else if (!leaders.length) {
        root.append(node('p', 'v144-note', '최소 출전 조건 충족 선수 없음'));
      } else {
        root.append(node('p', 'v144-note', isFinal ? '시즌 수상자' : '현재 1위'));
        for (const row of leaders) {
          const line = node('div', 'dfl-yashin-summary');
          line.append(identity(row, 'strong'), node('b', '', decimal(row.score)));
          root.append(line);
        }
      }
      if (mode === 'home' && data.review?.length) {
        root.append(node('p', 'v144-note', coverageNote));
      }
    }, mode !== 'career');
    if (mode === 'career') root.querySelector('[role="status"]').hidden = true;
  }

  function home() {
    const root = document.getElementById('dflHomeYashin');
    if (root && Date.now() >= homeRefreshAt) {
      homeRefreshAt = Date.now() + 30000;
      summary(root, 'home');
    }
  }

  window.DFLYashin = {panel, summary, home, invalidate() {
    invalidate();
    homeRefreshAt = 0;
  }};
  window.addEventListener('focus', () => {
    if (document.getElementById('v140Portal')?.classList.contains('active')) home();
  });
})();
