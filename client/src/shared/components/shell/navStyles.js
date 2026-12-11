// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The marker of the active navigation item (rail, area panel): an inset bar in
 * the primary colour on the left. Its width is a token (`--if-nav-marker`): 0
 * in the Classic look, 4 px in the IntraFind look, so the active item is not
 * told by colour alone where the look asks for it.
 */
export const ACTIVE_MARKER = 'shadow-[inset_var(--if-nav-marker)_0_0_var(--if-primary)]';

/** The weight of the active row's label (`--if-nav-active-weight`: 500 Classic, 600 IntraFind). */
export const ACTIVE_ROW_WEIGHT = 'font-(weight:--if-nav-active-weight)';
