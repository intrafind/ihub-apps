// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a scripted model answers for the synthetic statements of
 * `tests/fixtures/stellungnahmen/`: shared by the goldens of the legacy law
 * consultation (`legacyWorkflow.js`) and its rebuild on the new steps
 * (`lawConsultationRebuilt.mjs`), so both read the same answers.
 *
 * @module tests/golden/surfaces/statementAnswers
 */

/** What the extraction step answers for one statement. */
export const extraction = fields => JSON.stringify({ demandedChanges: [], quotes: [], ...fields });

/** What the extraction step answers for each readable uploaded statement, in file order. */
export const STATEMENT_ANSWERS = [
  extraction({
    organisation: 'Verband der Musterkassen',
    title: 'Stellungnahme zum Entwurf des MLNG',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 2 MLNG',
        summary: 'Streichung der Begrenzung der Bezugsdauer auf 52 Wochen',
        sourceQuote:
          'Wir fordern, § 12 Absatz 2 zu streichen und die geltende Regelung beizubehalten.'
      },
      {
        paragraphReference: '§ 14 MLNG',
        summary: 'Verlängerung der Meldefrist auf zehn Tage',
        sourceQuote: 'Wir fordern, die Meldefrist in § 14 auf zehn Tage zu verlängern.'
      }
    ],
    quotes: [{ text: 'Die Bezugsdauer darf nicht auf 52 Wochen begrenzt werden.' }]
  }),
  extraction({
    organisation: 'Musterkammer Nord',
    title: 'Stellungnahme zum Entwurf des MLNG',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 3 MLNG',
        summary: 'Aufnahme einer Härtefallregelung',
        sourceQuote: 'Wir fordern jedoch, in § 12 Absatz 3 eine Härtefallregelung aufzunehmen.'
      }
    ],
    quotes: [{ text: 'Die Kammer unterstützt die Befristung in § 12 Absatz 2 MLNG ausdrücklich.' }]
  }),
  // The scan: no text reached the model.
  extraction({ organisation: '', title: '' }),
  extraction({
    organisation: 'Arbeitsgemeinschaft Musterverbände',
    title: 'Stellungnahme zum Entwurf des MLNG, ausführliche Fassung',
    demandedChanges: [
      {
        paragraphReference: '§ 12 und § 14 MLNG',
        summary: 'Überarbeitung des Entwurfs',
        sourceQuote: 'Wir fordern insgesamt, den Entwurf in § 12 und § 14 zu überarbeiten.'
      }
    ]
  }),
  extraction({
    organisation: 'Bündnis für Ärztinnen, Ärzte und Pflegekräfte',
    title: 'Änderungsvorschläge im Überblick',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 2',
        summary: 'Beibehaltung der 78 Wochen',
        sourceQuote: 'Beibehaltung der 78 Wochen'
      },
      {
        paragraphReference: '§ 20',
        summary: 'Übergang 18 Monate, zusätzlich Härtefälle',
        sourceQuote: 'Übergang 18 Monate, zusätzlich Härtefälle'
      }
    ],
    quotes: [{ text: 'Die Größe der Übergangsbeträge ist „unzureichend“' }]
  })
];

/**
 * What the extraction step answers for each document that could be loaded, in the order the
 * workflow reads them: the order in which the searches first found them.
 */
export const IFINDER_ANSWERS = [
  // bmg-st-0001
  extraction({
    organisation: 'Verband der Musterkassen',
    title: 'Stellungnahme zum Entwurf des MLNG',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 2 MLNG',
        summary: 'Streichung der Begrenzung der Bezugsdauer auf 52 Wochen',
        sourceQuote:
          'Wir fordern, § 12 Absatz 2 zu streichen und die geltende Regelung beizubehalten.'
      },
      {
        paragraphReference: '§ 14 MLNG',
        summary: 'Verlängerung der Meldefrist auf zehn Tage',
        sourceQuote: 'Wir fordern, die Meldefrist in § 14 auf zehn Tage zu verlängern.'
      }
    ],
    quotes: [{ text: 'Die Bezugsdauer darf nicht auf 52 Wochen begrenzt werden.' }]
  }),
  // bmg-st-0002
  extraction({
    organisation: 'Musterkammer Nord',
    title: 'Stellungnahme der Musterkammer Nord',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 3 MLNG',
        summary: 'Aufnahme einer Härtefallregelung',
        sourceQuote: 'Wir fordern jedoch, in § 12 Absatz 3 eine Härtefallregelung aufzunehmen.'
      }
    ]
  }),
  // bmg-st-0004
  extraction({
    organisation: 'Bündnis für Ärztinnen, Ärzte und Pflegekräfte',
    title: 'Änderungsvorschläge im Überblick',
    demandedChanges: [
      {
        paragraphReference: '§ 12 Abs. 2',
        summary: 'Beibehaltung der 78 Wochen',
        sourceQuote: 'Beibehaltung der 78 Wochen'
      }
    ],
    quotes: [{ text: 'Die Größe der Übergangsbeträge ist „unzureichend“' }]
  }),
  // bmg-st-0003, longer than the workflow reads: the model gets the first 50,000 characters.
  extraction({
    organisation: 'Arbeitsgemeinschaft Musterverbände',
    title: 'Stellungnahme zum Entwurf des MLNG, ausführliche Fassung',
    demandedChanges: [
      {
        paragraphReference: '§ 12 und § 14 MLNG',
        summary: 'Überarbeitung des Entwurfs',
        sourceQuote: 'Wir fordern insgesamt, den Entwurf in § 12 und § 14 zu überarbeiten.'
      }
    ]
  }),
  // bmg-st-0005, the scan: the index holds no text for it.
  extraction({ organisation: '', title: '' })
  // bmg-st-0006 cannot be loaded (404): the workflow skips it and no model is asked.
];
