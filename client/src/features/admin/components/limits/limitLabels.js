// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words of Admin → Platform → Limits & retention: the four categories, the
 * blocks inside them, and every field by its id (`/api/admin/limits`).
 * A field the client does not know yet is shown by its id.
 */

/** The categories in page order, with title, one-line description and icon. */
export function limitCategories(t) {
  return [
    {
      id: 'usage',
      icon: 'chart-bar',
      title: t('admin.limits.categories.usage.title', 'Usage'),
      description: t(
        'admin.limits.categories.usage.description',
        'How many tokens one person may use across all models, and when budgets reset.'
      )
    },
    {
      id: 'storage',
      icon: 'paper-clip',
      title: t('admin.limits.categories.storage.title', 'Storage'),
      description: t(
        'admin.limits.categories.storage.description',
        'How much one person, one chat and the whole server may store in uploaded files.'
      )
    },
    {
      id: 'retention',
      icon: 'clock',
      title: t('admin.limits.categories.retention.title', 'Retention'),
      description: t(
        'admin.limits.categories.retention.description',
        'How long chats, files and runs are kept before the daily cleanup deletes them.'
      )
    },
    {
      id: 'runs',
      icon: 'play',
      title: t('admin.limits.categories.runs.title', 'Runs'),
      description: t(
        'admin.limits.categories.runs.description',
        'How long one answer may take and how many scheduled runs execute at once.'
      )
    }
  ];
}

/** Headings of the blocks inside a category's editor. */
export function limitBlockTitle(t, block) {
  const titles = {
    allModels: t('admin.limits.blocks.allModels', 'Budget across all models (per person)'),
    perUser: t('admin.limits.blocks.perUser', 'Per person'),
    perChat: t('admin.limits.blocks.perChat', 'Per chat or scheduled task'),
    api: t('admin.limits.blocks.api', 'Inference API files'),
    server: t('admin.limits.blocks.server', 'Whole server'),
    chats: t('admin.limits.blocks.chats', 'Chats'),
    files: t('admin.limits.blocks.files', 'Uploaded files'),
    groups: t('admin.limits.blocks.groups', 'Groups'),
    runs: t('admin.limits.blocks.runs', 'Runs and projects'),
    records: t('admin.limits.blocks.records', 'Records'),
    interactive: t('admin.limits.blocks.interactive', 'Answers people wait for'),
    unattended: t('admin.limits.blocks.unattended', 'Scheduled tasks'),
    autonomous: t('admin.limits.blocks.autonomous', 'Agents working until done'),
    subAgents: t('admin.limits.blocks.subAgents', 'Sub-agents'),
    documentTranslation: t('admin.limits.blocks.documentTranslation', 'Document translation'),
    pdfAccessibility: t('admin.limits.blocks.pdfAccessibility', 'PDF accessibility repair')
  };
  return titles[block] || block;
}

/** Label and hint of a field. */
export function limitFieldText(t, id) {
  const texts = {
    'usage.allModels.day': [t('admin.limits.fields.allModelsDay', 'Per day'), ''],
    'usage.allModels.week': [t('admin.limits.fields.allModelsWeek', 'Per week'), ''],
    'usage.allModels.month': [t('admin.limits.fields.allModelsMonth', 'Per month'), ''],
    'storage.maxUserBytes': [
      t('admin.limits.fields.maxUserBytes', 'Files per person'),
      t(
        'admin.limits.fields.maxUserBytesHint',
        'Everything one person has uploaded to chats, scheduled tasks and the Inference API.'
      )
    ],
    'storage.evictOldestOriginals': [
      t('admin.limits.fields.evictOldestOriginals', 'When full, remove the oldest originals first'),
      t(
        'admin.limits.fields.evictOldestOriginalsHint',
        'Their text stays with the chat. Off: a new upload is refused instead.'
      )
    ],
    'storage.maxChatBytes': [
      t('admin.limits.fields.maxChatBytes', 'Files per chat'),
      t(
        'admin.limits.fields.maxChatBytesHint',
        'All files of one chat or one scheduled task together.'
      )
    ],
    'storage.maxChatFiles': [t('admin.limits.fields.maxChatFiles', 'Number of files per chat'), ''],
    'storage.maxFileBytes': [
      t('admin.limits.fields.maxFileBytes', 'Largest file'),
      t('admin.limits.fields.maxFileBytesHint', 'A larger upload is refused.')
    ],
    'storage.maxMessagesPerChat': [
      t('admin.limits.fields.maxMessagesPerChat', 'Messages per chat'),
      t(
        'admin.limits.fields.maxMessagesPerChatHint',
        'Once a chat grows past this, its oldest messages are dropped.'
      )
    ],
    'storage.maxApiFiles': [t('admin.limits.fields.maxApiFiles', 'Number of files per person'), ''],
    'storage.maxApiBytes': [t('admin.limits.fields.maxApiBytes', 'Size per person'), ''],
    'storage.maxServerBytes': [
      t('admin.limits.fields.maxServerBytes', 'All uploaded files'),
      t('admin.limits.fields.maxServerBytesHint', 'All uploaded files of all people together.')
    ],
    'retention.keptChats': [
      t('admin.limits.fields.keptChats', 'Kept chats'),
      t('admin.limits.fields.keptChatsHint', 'Counted from the last message of the chat.')
    ],
    'retention.maxChatsPerUser': [
      t('admin.limits.fields.maxChatsPerUser', 'Chats per person'),
      t(
        'admin.limits.fields.maxChatsPerUserHint',
        'Each person keeps this many most recent chats; older ones are deleted.'
      )
    ],
    'retention.temporaryChats': [
      t('admin.limits.fields.temporaryChats', 'Temporary chats'),
      t(
        'admin.limits.fields.temporaryChatsHint',
        "Incognito chats, guests' chats and every chat while the history is off. They always expire, at most after 30 days."
      )
    ],
    'retention.translations': [
      t('admin.limits.fields.translations', 'Translated documents'),
      t(
        'admin.limits.fields.translationsHint',
        'The original, its texts and the translated file, counted from the last change.'
      )
    ],
    'runs.documentTranslation.maxConcurrentJobs': [
      t('admin.limits.fields.translationJobs', 'Translations at once'),
      t(
        'admin.limits.fields.translationJobsHint',
        'In the whole installation. Each person has one at a time; more wait.'
      )
    ],
    'runs.documentTranslation.callsPerJob': [
      t('admin.limits.fields.translationCalls', 'Model requests at once per translation'),
      t(
        'admin.limits.fields.translationCallsHint',
        'More is faster, and leaves less of the model for chats.'
      )
    ],
    'runs.documentTranslation.maxJobMinutes': [
      t('admin.limits.fields.translationMinutes', 'Longest translation'),
      t(
        'admin.limits.fields.translationMinutesHint',
        'Then it stops. What is translated is kept, and the person can continue.'
      )
    ],
    'retention.pdfRepairs': [
      t('admin.limits.fields.pdfRepairs', 'Repaired PDF files'),
      t(
        'admin.limits.fields.pdfRepairsHint',
        'The originals and the repaired copies, counted from the last change.'
      )
    ],
    'runs.pdfAccessibility.maxConcurrentJobs': [
      t('admin.limits.fields.pdfRepairJobs', 'Repairs at once'),
      t(
        'admin.limits.fields.pdfRepairJobsHint',
        'In the whole installation. Each person has one at a time; more wait.'
      )
    ],
    'runs.pdfAccessibility.filesAtOnce': [
      t('admin.limits.fields.pdfRepairFilesAtOnce', 'Files at once per repair'),
      t(
        'admin.limits.fields.pdfRepairFilesAtOnceHint',
        'Each keeps one processor busy. Leave some for the server itself.'
      )
    ],
    'runs.pdfAccessibility.maxFiles': [
      t('admin.limits.fields.pdfRepairMaxFiles', 'Files per repair'),
      t(
        'admin.limits.fields.pdfRepairMaxFilesHint',
        'All files of an upload, those in ZIP archives included.'
      )
    ],
    'runs.pdfAccessibility.maxPagesPerFile': [
      t('admin.limits.fields.pdfRepairMaxPages', 'Pages per PDF file'),
      t(
        'admin.limits.fields.pdfRepairMaxPagesHint',
        'A longer file is handed back unchanged and listed.'
      )
    ],
    'runs.pdfAccessibility.maxMinutesPerFile': [
      t('admin.limits.fields.pdfRepairMaxMinutes', 'Longest repair of one file'),
      t(
        'admin.limits.fields.pdfRepairMaxMinutesHint',
        'Then the next file is worked on. Waiting for a model does not count.'
      )
    ],
    'retention.originalFiles': [
      t('admin.limits.fields.originalFiles', 'Original files'),
      t(
        'admin.limits.fields.originalFilesHint',
        'Afterwards only the text of a chat file stays, until the chat is deleted. Files of scheduled tasks stay as long as the task.'
      )
    ],
    'retention.groupMax': [
      t('admin.limits.fields.groupMax', 'Longest a group may keep'),
      t(
        'admin.limits.fields.groupMaxHint',
        "A group can keep its members' chats and original files longer than the values above, up to this. No limit: also forever."
      )
    ],
    'retention.workflowRuns': [t('admin.limits.fields.workflowRuns', 'Finished workflow runs'), ''],
    'retention.taskRuns': [t('admin.limits.fields.taskRuns', 'Scheduled task runs'), ''],
    'retention.projects': [
      t('admin.limits.fields.projects', 'Projects'),
      t('admin.limits.fields.projectsHint', 'Counted from the last change of a personal project.')
    ],
    'retention.runLog': [
      t('admin.limits.fields.runLog', 'Run log'),
      t('admin.limits.fields.runLogHint', 'The step-by-step record of every run.')
    ],
    'retention.auditLog': [t('admin.limits.fields.auditLog', 'Audit log'), ''],
    'retention.agentChanges': [
      t('admin.limits.fields.agentChanges', 'What agents changed'),
      t(
        'admin.limits.fields.agentChangesHint',
        'Which agent changed something in a connected system, when, for whom and who allowed it. It stays when the chat or the agent is deleted.'
      )
    ],
    'retention.provenance': [t('admin.limits.fields.provenance', 'Provenance records'), ''],
    'runs.interactive.maxWallClockMinutes': [
      t('admin.limits.fields.interactiveMaxWallClockMinutes', 'Time limit of an answer'),
      t(
        'admin.limits.fields.interactiveMaxWallClockMinutesHint',
        'At the limit the answer stops as with Stop answer and keeps what it wrote.'
      )
    ],
    'runs.interactive.maxToolRounds': [
      t('admin.limits.fields.interactiveMaxToolRounds', 'Tool rounds per answer'),
      ''
    ],
    'runs.unattended.maxConcurrent': [
      t('admin.limits.fields.unattendedMaxConcurrent', 'Runs at the same time'),
      t('admin.limits.fields.unattendedMaxConcurrentHint', 'Runs beyond this wait in the queue.')
    ],
    'runs.unattended.maxConcurrentPerUser': [
      t('admin.limits.fields.unattendedMaxConcurrentPerUser', 'Runs at the same time per person'),
      ''
    ],
    'runs.unattended.maxWallClockMinutes': [
      t('admin.limits.fields.unattendedMaxWallClockMinutes', 'Longest run'),
      ''
    ],
    'runs.autonomous.maxWallClockMinutes': [
      t('admin.limits.fields.autonomousMaxWallClockMinutes', 'Time limit of a goal'),
      t(
        'admin.limits.fields.autonomousMaxWallClockMinutesHint',
        'At the limit the agent stops and the chat shows what is still open.'
      )
    ],
    'runs.autonomous.maxToolRounds': [
      t('admin.limits.fields.autonomousMaxToolRounds', 'Tool rounds per goal'),
      ''
    ],
    'runs.autonomous.maxTokensPerRun': [
      t('admin.limits.fields.autonomousMaxTokensPerRun', 'Tokens per goal'),
      ''
    ],
    'runs.autonomous.maxContinuations': [
      t('admin.limits.fields.autonomousMaxContinuations', 'New runs per goal'),
      t(
        'admin.limits.fields.autonomousMaxContinuationsHint',
        'When a run reaches a limit with its goal open, the agent goes on in a new run, this many times. 0: it stops.'
      )
    ],
    'runs.subAgents.maxPerRun': [
      t('admin.limits.fields.subAgentsMaxPerRun', 'Sub-agents per answer'),
      t(
        'admin.limits.fields.subAgentsMaxPerRunHint',
        'Without a number the level of the app or workflow decides: up to 3 at Normal, up to 10 at Extensive. A number is the most any level allows. 0: no sub-agents.'
      )
    ],
    'runs.subAgents.maxConcurrentPerUser': [
      t(
        'admin.limits.fields.subAgentsMaxConcurrentPerUser',
        'Sub-agents working at the same time per person'
      ),
      t(
        'admin.limits.fields.subAgentsMaxConcurrentPerUserHint',
        'A sub-agent beyond this is not started, and the answer goes on without it.'
      )
    ],
    'runs.subAgents.maxConcurrent': [
      t('admin.limits.fields.subAgentsMaxConcurrent', 'Sub-agents working at once, all users'),
      t(
        'admin.limits.fields.subAgentsMaxConcurrentHint',
        'A sub-agent beyond this is not started, and the answer goes on without it.'
      )
    ],
    'runs.subAgents.maxConcurrentPerModel': [
      t(
        'admin.limits.fields.subAgentsMaxConcurrentPerModel',
        'Sub-agents working at once with one model'
      ),
      t(
        'admin.limits.fields.subAgentsMaxConcurrentPerModelHint',
        'Keeps places of a model free for chats. A sub-agent beyond this is not started.'
      )
    ],
    'runs.subAgents.maxToolRounds': [
      t('admin.limits.fields.subAgentsMaxToolRounds', 'Tool rounds per sub-agent'),
      ''
    ],
    'runs.subAgents.maxWallClockMinutes': [
      t('admin.limits.fields.subAgentsMaxWallClockMinutes', 'Time limit of a sub-agent'),
      t(
        'admin.limits.fields.subAgentsMaxWallClockMinutesHint',
        'Shortly before the limit the sub-agent is told to write its report with what it has.'
      )
    ],
    'runs.subAgents.maxTokens': [
      t('admin.limits.fields.subAgentsMaxTokens', 'Tokens per sub-agent'),
      t(
        'admin.limits.fields.subAgentsMaxTokensHint',
        'At the level Normal a sub-agent gets half of this.'
      )
    ],
    'runs.subAgents.maxTokensPerAnswer': [
      t(
        'admin.limits.fields.subAgentsMaxTokensPerAnswer',
        'Tokens of all sub-agents of one answer'
      ),
      t(
        'admin.limits.fields.subAgentsMaxTokensPerAnswerHint',
        'A sub-agent gets what is left of this. When too little is left, no further sub-agent starts and the answer goes on without it.'
      )
    ],
    'runs.subAgents.maxOutputChars': [
      t('admin.limits.fields.subAgentsMaxOutputChars', 'Characters of a report the answer reads'),
      t(
        'admin.limits.fields.subAgentsMaxOutputCharsHint',
        'The answer reads a summary of this length. The full report is kept with the chat.'
      )
    ],
    'runs.subAgents.background': [
      t('admin.limits.fields.subAgentsBackground', 'Sub-agents may work on after the answer'),
      t(
        'admin.limits.fields.subAgentsBackgroundHint',
        'The answer ends, the sub-agent works on, and its report continues the chat. Only in saved chats. Applies to the next answer.'
      )
    ]
  };
  const [label, hint] = texts[id] || [id, ''];
  return { label, hint };
}
