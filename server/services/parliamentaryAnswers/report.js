// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Writes the drafts of an inquiry as one markdown text: per question the
 * draft, what only the ministry can add, contradictions, and the evidence.
 * The text is German, as the inquiry and its answers are.
 *
 * @module services/parliamentaryAnswers/report
 */
import { deDate } from './figures.js';
import { sourceName } from './answerDocument.js';

/** A text from a document or a model as plain words: no markup, no line breaks. */
export function plain(value, limit = 4000) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = text.length > limit ? `${text.slice(0, limit)}…` : text;
  return cut.replace(/([\\`*_{}[\]<>|~#])/g, '\\$1');
}

const linkOf = source =>
  /^https?:\/\/[^\s<>()]+$/.test(source.url)
    ? `[${plain(sourceName(source))}](${source.url})`
    : plain(sourceName(source));

const STATUS = {
  beantwortbar: 'aus früheren Antworten belegt',
  teilweise: 'teilweise belegt',
  nur_ressort: 'nur vom Haus zu beantworten'
};

function knownValue(known) {
  if (!known) return '';
  const value = [known.value, known.unit].filter(Boolean).join(' ');
  const where = [known.period, known.drs && `Drucksache ${known.drs}`].filter(Boolean).join(', ');
  return ` Zuletzt veröffentlicht: ${plain(value)}${where ? ` (${plain(where)})` : ''}.`;
}

function conflictLine(conflict, byId) {
  const side = ({ text, src }) =>
    `„${plain(text, 400)}“ (${byId[src] ? linkOf(byId[src]) : plain(src)})`;
  const kind = conflict.show === 'warnung' ? '**Widerspruch:** ' : 'Abweichung: ';
  return `- ${kind}${side(conflict.a)} gegenüber ${side(conflict.b)}. ${plain(conflict.reason || conflict.why)}`;
}

function questionPart(question, answer) {
  const lines = [`## Frage ${question.n}`, '', `> ${plain(question.text)}`, ''];
  if (!answer) {
    lines.push(
      '**Kein Entwurf.** Diese Frage konnte nicht bearbeitet werden. Bitte starten Sie den Ablauf für diese Frage erneut.',
      ''
    );
    return lines;
  }
  const { checked, sources } = answer;
  const byId = Object.fromEntries(sources.map(source => [source.id, source]));
  const kept = checked.sentences.filter(sentence => sentence.ok);
  const struck = checked.sentences.filter(sentence => !sentence.ok);

  lines.push('### Entwurf', '');
  if (kept.length > 0) {
    lines.push(
      checked.sentences
        .map(s =>
          s.ok ? `${plain(s.text)}${s.calc ? ' (eigene Berechnung)' : ''}` : `**${plain(s.gap)}**`
        )
        .join(' '),
      ''
    );
  } else {
    lines.push('In den gefundenen früheren Antworten steht dazu nichts Belegbares.', '');
  }

  if (checked.ministry.length > 0) {
    lines.push('### Nur das Haus kann ergänzen', '');
    for (const { what, why, origin, last_known: known } of checked.ministry) {
      const reason = why ? ` ${plain(why)}` : '';
      const from = origin ? ` Herkunft der früheren Angabe: ${plain(origin)}.` : '';
      lines.push(`- **${plain(what)}**${reason}${from}${knownValue(known)}`);
    }
    lines.push('');
  }

  if (checked.conflicts.length > 0) {
    lines.push('### Unterschiedliche Angaben in früheren Antworten', '');
    lines.push(...checked.conflicts.map(conflict => conflictLine(conflict, byId)), '');
  }

  if (kept.length > 0) {
    lines.push(
      '### Belege',
      '',
      '| Satz | Quelle | Wortlaut der Quelle | Hinweis |',
      '| --- | --- | --- | --- |'
    );
    for (const sentence of kept) {
      const from = sentence.src
        .filter(id => byId[id])
        .map(id => linkOf(byId[id]))
        .join('; ');
      const quote = sentence.quoteOk.map(text => `„${plain(text, 500)}“`).join(' ');
      const notes = sentence.problems.map(problem => plain(problem.msg)).join(' ');
      lines.push(`| ${plain(sentence.text, 300)} | ${from || 'keine'} | ${quote} | ${notes} |`);
    }
    lines.push('');
  }

  if (struck.length > 0) {
    lines.push(
      '### Gestrichene Sätze',
      '',
      'Die Prüfung hat diese Sätze nicht bestätigt. Sie stehen nicht im Entwurf.',
      ''
    );
    for (const sentence of struck) {
      const why = sentence.problems.filter(problem => problem.level === 'error');
      lines.push(
        `- ~~${plain(sentence.text)}~~ ${why.map(problem => plain(problem.msg)).join(' ')}`
      );
    }
    lines.push('');
  }

  if (answer.unreadable > 0) {
    lines.push(`${answer.unreadable} weitere Treffer konnten nicht gelesen werden.`, '');
  }
  if (sources.length === 0) {
    lines.push('Zu dieser Frage wurde keine frühere Antwort gefunden.', '');
  }
  if (sources.length > 0) {
    lines.push('### Gelesene frühere Antworten', '');
    for (const source of sources) {
      const notes = [
        source.whole && 'ganzes Dokument gelesen, Fundstelle bitte prüfen',
        source.cut && 'gekürzt gelesen'
      ].filter(Boolean);
      const title = source.drs && source.title ? `: ${plain(source.title, 200)}` : '';
      lines.push(`- ${linkOf(source)}${title}${notes.length ? ` (${notes.join('; ')})` : ''}`);
    }
    lines.push('');
  }
  return lines;
}

/**
 * @param {Object} params
 * @param {Object} params.inquiry - What `parliament.split-inquiry` returned.
 * @param {Array<Object>} params.answers - What `parliament.check-draft` returned, per question.
 * @returns {string}
 */
export function reportOf({ inquiry, answers }) {
  const byNumber = new Map(answers.map(answer => [answer.key, answer]));
  const title = plain(inquiry.title || 'Parlamentarische Anfrage', 300);
  const lines = [
    `# Antwortentwurf: ${title}`,
    '',
    `**Entwurf, nicht abgestimmt.** Stand ${deDate(inquiry.today)}. Ein Mensch prüft, ergänzt und zeichnet. Aussagen und Zahlen stammen nur aus den genannten früheren Antworten.`,
    ''
  ];
  if (inquiry.warnings.length > 0) {
    lines.push(
      '**Beim Aufteilen der Anfrage aufgefallen:**',
      '',
      ...inquiry.warnings.map(w => `- ${plain(w)}`),
      ''
    );
  }
  lines.push('| Frage | Stand | Offene Punkte | Widersprüche |', '| --- | --- | --- | --- |');
  for (const question of inquiry.questions) {
    const checked = byNumber.get(question.key)?.checked;
    lines.push(
      checked
        ? `| ${question.n} | ${STATUS[checked.status] ?? ''} | ${checked.ministry.length} | ${checked.conflicts.filter(c => c.show === 'warnung').length} |`
        : `| ${question.n} | kein Entwurf | | |`
    );
  }
  lines.push('');
  for (const question of inquiry.questions) {
    lines.push(...questionPart(question, byNumber.get(question.key)));
  }
  return lines.join('\n');
}
