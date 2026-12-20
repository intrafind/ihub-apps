// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What fills the context (#4486): the indicator opens a panel with the
 * server's split, plus what came after the last answer as conversation.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ContextUsageButton from '../../../client/src/features/chat/context/ContextUsageButton';
import { contextPartsOf } from '../../../client/src/features/chat/context/contextParts';

const USAGE = { inputTokens: 1300, contextWindow: 32000, maxOutputTokens: 4000, remaining: 26700 };

describe('contextPartsOf', () => {
  it('adds what came after the server figure to the conversation', () => {
    const { parts, detailed } = contextPartsOf({
      serverBreakdown: { instructions: 300, tools: 200, conversation: 400, toolResults: 300 },
      systemTokens: 50,
      addedTokens: 100
    });
    expect(detailed).toBe(true);
    expect(parts).toEqual({ instructions: 300, tools: 200, conversation: 500, toolResults: 300 });
  });

  it('without a split tells only instructions and conversation apart', () => {
    const { parts, detailed } = contextPartsOf({
      serverBreakdown: null,
      systemTokens: 50,
      addedTokens: 70
    });
    expect(detailed).toBe(false);
    expect(parts).toEqual({ instructions: 50, tools: 0, conversation: 70, toolResults: 0 });
  });

  it('an older answer stored without a split puts all but the instructions on conversation', () => {
    // Stored 1200, then a 100-token draft: the indicator shows 1300.
    const { parts } = contextPartsOf({
      serverBreakdown: null,
      systemTokens: 50,
      addedTokens: 100,
      totalTokens: 1300
    });
    expect(parts).toEqual({ instructions: 50, tools: 0, conversation: 1250, toolResults: 0 });
  });
});

describe('ContextUsageButton', () => {
  const breakdown = contextPartsOf({
    serverBreakdown: { instructions: 300, tools: 200, conversation: 400, toolResults: 300 },
    addedTokens: 100
  });

  it('opens and closes the panel from the indicator and with Escape', () => {
    render(<ContextUsageButton usage={USAGE} breakdown={breakdown} />);
    const button = screen.getByTestId('context-usage-button');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByTestId('context-usage-panel');
    expect(panel).toHaveTextContent('Instructions');
    expect(panel).toHaveTextContent('Tools');
    expect(panel).toHaveTextContent('Tool results');
    expect(panel).toHaveTextContent('~500');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('context-usage-panel')).toBeNull();
  });

  it('lists only instructions and conversation without a split from the server', () => {
    render(
      <ContextUsageButton
        usage={USAGE}
        breakdown={contextPartsOf({ serverBreakdown: null, systemTokens: 50, addedTokens: 70 })}
      />
    );
    fireEvent.click(screen.getByTestId('context-usage-button'));
    const panel = screen.getByTestId('context-usage-panel');
    expect(panel).toHaveTextContent('Conversation');
    expect(panel).not.toHaveTextContent('Tool results');
  });
});
