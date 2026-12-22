// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { buildAssetUrl } from '../../utils/runtimeBasePath';
import { getPackageAssetUrl } from '../../utils/packageAssets';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  ArrowDownTrayIcon,
  CameraIcon,
  ChatBubbleLeftIcon,
  ChatBubbleLeftRightIcon,
  CheckIcon as OutlineCheckIcon,
  CheckCircleIcon as OutlineCheckCircleIcon,
  FlagIcon as OutlineFlagIcon,
  ClipboardIcon,
  CloudIcon,
  EyeIcon,
  EyeSlashIcon,
  PlayIcon,
  LinkIcon,
  CpuChipIcon,
  PencilSquareIcon,
  PencilIcon,
  ArrowPathIcon,
  TrashIcon as OutlineTrashIcon,
  HandThumbUpIcon as OutlineHandThumbUpIcon,
  HandThumbDownIcon as OutlineHandThumbDownIcon,
  QuestionMarkCircleIcon as OutlineQuestionMarkCircleIcon,
  GlobeAltIcon,
  SparklesIcon as OutlineSparklesIcon,
  EnvelopeIcon as OutlineEnvelopeIcon,
  CalendarIcon as OutlineCalendarIcon,
  ShareIcon as OutlineShareIcon,
  DocumentMagnifyingGlassIcon as OutlineDocumentMagnifyingGlassIcon,
  UsersIcon as OutlineUsersIcon,
  LightBulbIcon as OutlineLightBulbIcon,
  CodeBracketIcon as OutlineCodeBracketIcon,
  ClockIcon,
  XMarkIcon,
  DocumentTextIcon as OutlineDocumentTextIcon,
  PaperClipIcon as OutlinePaperClipIcon,
  MicrophoneIcon as OutlineMicrophoneIcon,
  MagnifyingGlassIcon,
  InformationCircleIcon as OutlineInformationCircleIcon,
  Cog6ToothIcon,
  AdjustmentsHorizontalIcon,
  StarIcon as OutlineStarIcon,
  XCircleIcon,
  UserIcon,
  ExclamationCircleIcon as OutlineExclamationCircleIcon,
  ExclamationTriangleIcon as OutlineExclamationTriangleIcon,
  AcademicCapIcon as OutlineAcademicCapIcon,
  ListBulletIcon,
  PlusCircleIcon,
  MinusCircleIcon,
  SwatchIcon,
  BriefcaseIcon,
  PaintBrushIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronRightIcon,
  Bars3Icon,
  FaceFrownIcon as OutlineFaceFrownIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUpIcon,
  FolderIcon,
  FolderOpenIcon,
  ServerIcon,
  TableCellsIcon as OutlineTableCellsIcon,
  DocumentDuplicateIcon as OutlineDocumentDuplicateIcon,
  PresentationChartBarIcon as OutlinePresentationChartBarIcon,
  SunIcon as OutlineSunIcon,
  MoonIcon as OutlineMoonIcon,
  ComputerDesktopIcon as OutlineComputerDesktopIcon,
  ChartBarIcon as OutlineChartBarIcon,
  ShieldExclamationIcon as OutlineShieldExclamationIcon,
  HomeIcon as OutlineHomeIcon,
  ArrowUpTrayIcon as OutlineArrowUpTrayIcon,
  WrenchIcon as OutlineWrenchIcon,
  RectangleStackIcon as OutlineRectangleStackIcon,
  CircleStackIcon as OutlineCircleStackIcon,
  BeakerIcon as OutlineBeakerIcon,
  DocumentPlusIcon as OutlineDocumentPlusIcon,
  SignalIcon as OutlineSignalIcon,
  TicketIcon as OutlineTicketIcon,
  KeyIcon as OutlineKeyIcon,
  ChevronLeftIcon as OutlineChevronLeftIcon,
  ChevronDoubleLeftIcon as OutlineChevronDoubleLeftIcon,
  ChevronDoubleRightIcon as OutlineChevronDoubleRightIcon,
  ChevronUpDownIcon as OutlineChevronUpDownIcon,
  EllipsisVerticalIcon as OutlineEllipsisVerticalIcon,
  AdjustmentsVerticalIcon as OutlineAdjustmentsVerticalIcon,
  FunnelIcon as OutlineFunnelIcon,
  DocumentIcon as OutlineDocumentIcon,
  ShieldCheckIcon as OutlineShieldCheckIcon,
  CloudArrowUpIcon as OutlineCloudArrowUpIcon,
  ArchiveBoxIcon as OutlineArchiveBoxIcon,
  PlusIcon as OutlinePlusIcon,
  PhotoIcon,
  MusicalNoteIcon,
  LockClosedIcon,
  MapPinIcon,
  NoSymbolIcon,
  BookOpenIcon,
  DocumentChartBarIcon,
  HandRaisedIcon,
  ArrowsRightLeftIcon,
  ArrowsPointingOutIcon,
  ArrowsPointingInIcon,
  CubeIcon,
  Squares2X2Icon,
  StopCircleIcon,
  UserGroupIcon,
  PrinterIcon,
  BoltIcon,
  CursorArrowRaysIcon,
  SpeakerWaveIcon,
  PauseIcon,
  StopIcon,
  InboxIcon as OutlineInboxIcon,
  BellIcon as OutlineBellIcon,
  MegaphoneIcon as OutlineMegaphoneIcon
} from '@heroicons/react/24/outline';

import {
  CameraIcon as SolidCameraIcon,
  ChatBubbleLeftIcon as SolidChatBubbleLeftIcon,
  CheckIcon as SolidCheckIcon,
  CheckCircleIcon as SolidCheckCircleIcon,
  FlagIcon as SolidFlagIcon,
  CloudIcon as SolidCloudIcon,
  EyeIcon as SolidEyeIcon,
  EyeSlashIcon as SolidEyeSlashIcon,
  PlayIcon as SolidPlayIcon,
  LinkIcon as SolidLinkIcon,
  CpuChipIcon as SolidCpuChipIcon,
  TrashIcon as SolidTrashIcon,
  HandThumbUpIcon as SolidHandThumbUpIcon,
  HandThumbDownIcon as SolidHandThumbDownIcon,
  DocumentTextIcon as SolidDocumentTextIcon,
  PaperClipIcon as SolidPaperClipIcon,
  MicrophoneIcon as SolidMicrophoneIcon,
  StarIcon as SolidStarIcon,
  ExclamationCircleIcon as SolidExclamationCircleIcon,
  ExclamationTriangleIcon as SolidExclamationTriangleIcon,
  QuestionMarkCircleIcon as SolidQuestionMarkCircleIcon,
  GlobeAltIcon as SolidGlobeAltIcon,
  SparklesIcon as SolidSparklesIcon,
  EnvelopeIcon as SolidEnvelopeIcon,
  CalendarIcon as SolidCalendarIcon,
  ShareIcon as SolidShareIcon,
  DocumentMagnifyingGlassIcon as SolidDocumentMagnifyingGlassIcon,
  UsersIcon as SolidUsersIcon,
  LightBulbIcon as SolidLightBulbIcon,
  CodeBracketIcon as SolidCodeBracketIcon,
  ClockIcon as SolidClockIcon,
  AcademicCapIcon as SolidAcademicCapIcon,
  InformationCircleIcon as SolidInformationCircleIcon,
  PlusCircleIcon as SolidPlusCircleIcon,
  MinusCircleIcon as SolidMinusCircleIcon,
  SwatchIcon as SolidSwatchIcon,
  BriefcaseIcon as SolidBriefcaseIcon,
  PaintBrushIcon as SolidPaintBrushIcon,
  ChevronDownIcon as SolidChevronDownIcon,
  ChevronUpIcon as SolidChevronUpIcon,
  ChevronRightIcon as SolidChevronRightIcon,
  FaceFrownIcon as SolidFaceFrownIcon,
  ArrowTopRightOnSquareIcon as SolidArrowTopRightOnSquareIcon,
  ArrowUpIcon as SolidArrowUpIcon,
  FolderIcon as SolidFolderIcon,
  FolderOpenIcon as SolidFolderOpenIcon,
  ServerIcon as SolidServerIcon,
  TableCellsIcon as SolidTableCellsIcon,
  DocumentDuplicateIcon as SolidDocumentDuplicateIcon,
  PresentationChartBarIcon as SolidPresentationChartBarIcon,
  SunIcon as SolidSunIcon,
  MoonIcon as SolidMoonIcon,
  ComputerDesktopIcon as SolidComputerDesktopIcon,
  ChartBarIcon as SolidChartBarIcon,
  ShieldExclamationIcon as SolidShieldExclamationIcon,
  HomeIcon as SolidHomeIcon,
  ArrowUpTrayIcon as SolidArrowUpTrayIcon,
  WrenchIcon as SolidWrenchIcon,
  RectangleStackIcon as SolidRectangleStackIcon,
  CircleStackIcon as SolidCircleStackIcon,
  BeakerIcon as SolidBeakerIcon,
  DocumentPlusIcon as SolidDocumentPlusIcon,
  SignalIcon as SolidSignalIcon,
  TicketIcon as SolidTicketIcon,
  KeyIcon as SolidKeyIcon,
  ChevronLeftIcon as SolidChevronLeftIcon,
  ChevronDoubleLeftIcon as SolidChevronDoubleLeftIcon,
  ChevronDoubleRightIcon as SolidChevronDoubleRightIcon,
  ChevronUpDownIcon as SolidChevronUpDownIcon,
  EllipsisVerticalIcon as SolidEllipsisVerticalIcon,
  AdjustmentsVerticalIcon as SolidAdjustmentsVerticalIcon,
  FunnelIcon as SolidFunnelIcon,
  DocumentIcon as SolidDocumentIcon,
  ShieldCheckIcon as SolidShieldCheckIcon,
  CloudArrowUpIcon as SolidCloudArrowUpIcon,
  ArchiveBoxIcon as SolidArchiveBoxIcon,
  PlusIcon as SolidPlusIcon,
  PhotoIcon as SolidPhotoIcon,
  MusicalNoteIcon as SolidMusicalNoteIcon,
  LockClosedIcon as SolidLockClosedIcon,
  MapPinIcon as SolidMapPinIcon,
  NoSymbolIcon as SolidNoSymbolIcon,
  BookOpenIcon as SolidBookOpenIcon,
  DocumentChartBarIcon as SolidDocumentChartBarIcon,
  HandRaisedIcon as SolidHandRaisedIcon,
  ArrowsRightLeftIcon as SolidArrowsRightLeftIcon,
  ArrowsPointingOutIcon as SolidArrowsPointingOutIcon,
  ArrowsPointingInIcon as SolidArrowsPointingInIcon,
  CubeIcon as SolidCubeIcon,
  Squares2X2Icon as SolidSquares2X2Icon,
  StopCircleIcon as SolidStopCircleIcon,
  UserGroupIcon as SolidUserGroupIcon,
  PrinterIcon as SolidPrinterIcon,
  BoltIcon as SolidBoltIcon,
  CursorArrowRaysIcon as SolidCursorArrowRaysIcon,
  SpeakerWaveIcon as SolidSpeakerWaveIcon,
  PauseIcon as SolidPauseIcon,
  StopIcon as SolidStopIcon,
  InboxIcon as SolidInboxIcon,
  BellIcon as SolidBellIcon,
  MegaphoneIcon as SolidMegaphoneIcon
} from '@heroicons/react/24/solid';

// Custom icons not available in Heroicons. They mirror the Heroicons component
// contract (24x24 viewBox, className/title/rest props) so they can live in the
// iconMap alongside the imported ones.
const OutlineGhostIcon = ({ className, title, ...props }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    fill="none"
    viewBox="0 0 24 24"
    strokeWidth={1.5}
    stroke="currentColor"
    aria-hidden={title ? undefined : 'true'}
    className={className}
    {...props}
  >
    {title ? <title>{title}</title> : null}
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M19.5 10.5a7.5 7.5 0 0 0-15 0v9.75l2.625-2.25 2.437 2.25L12 18l2.438 2.25 2.437-2.25 2.625 2.25V10.5Z"
    />
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M9.375 10.125h.008v.008h-.008v-.008Zm5.25 0h.008v.008h-.008v-.008Z"
    />
  </svg>
);

const SolidGhostIcon = ({ className, title, ...props }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden={title ? undefined : 'true'}
    className={className}
    {...props}
  >
    {title ? <title>{title}</title> : null}
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2.25a8.25 8.25 0 0 0-8.25 8.25v9.75a.75.75 0 0 0 1.238.57l2.387-2.047 1.929 1.781a.75.75 0 0 0 1.017.001L12 18.77l1.679 1.786a.75.75 0 0 0 1.017-.001l1.929-1.781 2.387 2.046a.75.75 0 0 0 1.238-.569V10.5A8.25 8.25 0 0 0 12 2.25Zm-2.625 6.9a.975.975 0 1 0 0 1.95.975.975 0 0 0 0-1.95Zm5.25 0a.975.975 0 1 0 0 1.95.975.975 0 0 0 0-1.95Z"
    />
  </svg>
);

// A funnel with a slash: an exclusion filter ("is not"), as iFinder's
// searchbar shows it in a filter group's header. Heroicons has no such icon;
// this is its funnel outline with the stroke of its other "-slash" icons.
const OutlineFunnelSlashIcon = ({ className, title, ...props }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    fill="none"
    viewBox="0 0 24 24"
    strokeWidth={1.5}
    stroke="currentColor"
    aria-hidden={title ? undefined : 'true'}
    className={className}
    {...props}
  >
    {title ? <title>{title}</title> : null}
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z"
    />
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18" />
  </svg>
);

const iconMap = {
  arrowLeft: { outline: ArrowLeftIcon, solid: ArrowLeftIcon },
  'arrow-right': { outline: ArrowRightIcon, solid: ArrowRightIcon },
  undo: { outline: ArrowUturnLeftIcon, solid: ArrowUturnLeftIcon },
  redo: { outline: ArrowUturnRightIcon, solid: ArrowUturnRightIcon },
  camera: { outline: CameraIcon, solid: SolidCameraIcon },
  chat: { outline: ChatBubbleLeftRightIcon, solid: ChatBubbleLeftRightIcon },
  'chat-bubble': { outline: ChatBubbleLeftRightIcon, solid: ChatBubbleLeftRightIcon },
  'chat-bubble-left': { outline: ChatBubbleLeftIcon, solid: SolidChatBubbleLeftIcon },
  'chat-bubble-left-right': { outline: ChatBubbleLeftRightIcon, solid: ChatBubbleLeftRightIcon },
  check: { outline: OutlineCheckIcon, solid: SolidCheckIcon },
  cloud: { outline: CloudIcon, solid: SolidCloudIcon },
  'check-circle': { outline: OutlineCheckCircleIcon, solid: SolidCheckCircleIcon },
  flag: { outline: OutlineFlagIcon, solid: SolidFlagIcon },
  clearCircle: { outline: XCircleIcon, solid: XCircleIcon },
  close: { outline: XMarkIcon, solid: XMarkIcon },
  cog: { outline: Cog6ToothIcon, solid: Cog6ToothIcon },
  'color-swatch': { outline: SwatchIcon, solid: SolidSwatchIcon },
  copy: { outline: ClipboardIcon, solid: ClipboardIcon },
  'document-text': { outline: OutlineDocumentTextIcon, solid: SolidDocumentTextIcon },
  edit: { outline: PencilSquareIcon, solid: PencilSquareIcon },
  'exclamation-circle': {
    outline: OutlineExclamationCircleIcon,
    solid: SolidExclamationCircleIcon
  },
  'exclamation-triangle': {
    outline: OutlineExclamationTriangleIcon,
    solid: SolidExclamationTriangleIcon
  },
  'face-frown': { outline: OutlineFaceFrownIcon, solid: SolidFaceFrownIcon },
  format: { outline: Bars3Icon, solid: Bars3Icon },
  ghost: { outline: OutlineGhostIcon, solid: SolidGhostIcon },
  'information-circle': {
    outline: OutlineInformationCircleIcon,
    solid: SolidInformationCircleIcon
  },
  list: { outline: ListBulletIcon, solid: ListBulletIcon },
  menu: { outline: Bars3Icon, solid: Bars3Icon },
  'chevron-down': { outline: ChevronDownIcon, solid: SolidChevronDownIcon },
  chevronDown: { outline: ChevronDownIcon, solid: SolidChevronDownIcon },
  'chevron-up': { outline: ChevronUpIcon, solid: SolidChevronUpIcon },
  chevronUp: { outline: ChevronUpIcon, solid: SolidChevronUpIcon },
  'chevron-right': { outline: ChevronRightIcon, solid: SolidChevronRightIcon },
  chevronRight: { outline: ChevronRightIcon, solid: SolidChevronRightIcon },
  eye: { outline: EyeIcon, solid: SolidEyeIcon },
  'eye-slash': { outline: EyeSlashIcon, solid: SolidEyeSlashIcon },
  play: { outline: PlayIcon, solid: SolidPlayIcon },
  link: { outline: LinkIcon, solid: SolidLinkIcon },
  'cpu-chip': { outline: CpuChipIcon, solid: SolidCpuChipIcon },
  microphone: { outline: OutlineMicrophoneIcon, solid: SolidMicrophoneIcon },
  'minus-circle': { outline: MinusCircleIcon, solid: SolidMinusCircleIcon },
  'paint-brush': { outline: PaintBrushIcon, solid: SolidPaintBrushIcon },
  'paper-clip': { outline: OutlinePaperClipIcon, solid: SolidPaperClipIcon },
  pencil: { outline: PencilIcon, solid: PencilIcon },
  'plus-circle': { outline: PlusCircleIcon, solid: SolidPlusCircleIcon },
  refresh: { outline: ArrowPathIcon, solid: ArrowPathIcon },
  search: { outline: MagnifyingGlassIcon, solid: MagnifyingGlassIcon },
  settings: { outline: Cog6ToothIcon, solid: Cog6ToothIcon },
  sliders: { outline: AdjustmentsHorizontalIcon, solid: AdjustmentsHorizontalIcon },
  star: { outline: OutlineStarIcon, solid: SolidStarIcon },
  trash: { outline: OutlineTrashIcon, solid: SolidTrashIcon },
  user: { outline: UserIcon, solid: UserIcon },
  login: { outline: ArrowRightIcon, solid: ArrowRightIcon },
  logout: { outline: ArrowLeftIcon, solid: ArrowLeftIcon },
  x: { outline: XMarkIcon, solid: XMarkIcon },
  'thumbs-up': { outline: OutlineHandThumbUpIcon, solid: SolidHandThumbUpIcon },
  'thumbs-down': { outline: OutlineHandThumbDownIcon, solid: SolidHandThumbDownIcon },
  'question-mark-circle': {
    outline: OutlineQuestionMarkCircleIcon,
    solid: SolidQuestionMarkCircleIcon
  },
  'chat-bubbles': { outline: ChatBubbleLeftRightIcon, solid: ChatBubbleLeftRightIcon },
  globe: { outline: GlobeAltIcon, solid: SolidGlobeAltIcon },
  sparkles: { outline: OutlineSparklesIcon, solid: SolidSparklesIcon },
  mail: { outline: OutlineEnvelopeIcon, solid: SolidEnvelopeIcon },
  calendar: { outline: OutlineCalendarIcon, solid: SolidCalendarIcon },
  share: { outline: OutlineShareIcon, solid: SolidShareIcon },
  'document-search': {
    outline: OutlineDocumentMagnifyingGlassIcon,
    solid: SolidDocumentMagnifyingGlassIcon
  },
  users: { outline: OutlineUsersIcon, solid: SolidUsersIcon },
  'light-bulb': { outline: OutlineLightBulbIcon, solid: SolidLightBulbIcon },
  code: { outline: OutlineCodeBracketIcon, solid: SolidCodeBracketIcon },
  clock: { outline: ClockIcon, solid: SolidClockIcon },
  'academic-cap': { outline: OutlineAcademicCapIcon, solid: SolidAcademicCapIcon },
  briefcase: { outline: BriefcaseIcon, solid: SolidBriefcaseIcon },
  download: { outline: ArrowDownTrayIcon, solid: ArrowDownTrayIcon },
  'external-link': { outline: ArrowTopRightOnSquareIcon, solid: SolidArrowTopRightOnSquareIcon },
  // Add commonly used aliases and missing icons
  save: { outline: OutlineCheckIcon, solid: SolidCheckIcon }, // Use check icon for save
  plus: { outline: PlusCircleIcon, solid: SolidPlusCircleIcon },
  warning: { outline: OutlineExclamationTriangleIcon, solid: SolidExclamationTriangleIcon },
  send: { outline: ArrowUpIcon, solid: SolidArrowUpIcon },
  'arrow-up': { outline: ArrowUpIcon, solid: SolidArrowUpIcon },
  folder: { outline: FolderIcon, solid: SolidFolderIcon },
  'folder-open': { outline: FolderOpenIcon, solid: SolidFolderOpenIcon },
  'hard-drive': { outline: ServerIcon, solid: SolidServerIcon },
  'table-cells': { outline: OutlineTableCellsIcon, solid: SolidTableCellsIcon },
  'document-duplicate': {
    outline: OutlineDocumentDuplicateIcon,
    solid: SolidDocumentDuplicateIcon
  },
  'presentation-chart-bar': {
    outline: OutlinePresentationChartBarIcon,
    solid: SolidPresentationChartBarIcon
  },
  // Aliases for export formats
  'file-text': { outline: OutlineDocumentTextIcon, solid: SolidDocumentTextIcon },
  table: { outline: OutlineTableCellsIcon, solid: SolidTableCellsIcon },
  // Dark mode toggle icons
  sun: { outline: OutlineSunIcon, solid: SolidSunIcon },
  moon: { outline: OutlineMoonIcon, solid: SolidMoonIcon },
  'computer-desktop': { outline: OutlineComputerDesktopIcon, solid: SolidComputerDesktopIcon },
  // Additional icons
  'chart-bar': { outline: OutlineChartBarIcon, solid: SolidChartBarIcon },
  chart: { outline: OutlineChartBarIcon, solid: SolidChartBarIcon },
  'shield-alert': { outline: OutlineShieldExclamationIcon, solid: SolidShieldExclamationIcon },
  home: { outline: OutlineHomeIcon, solid: SolidHomeIcon },
  upload: { outline: OutlineArrowUpTrayIcon, solid: SolidArrowUpTrayIcon },
  wrench: { outline: OutlineWrenchIcon, solid: SolidWrenchIcon },
  layers: { outline: OutlineRectangleStackIcon, solid: SolidRectangleStackIcon },
  database: { outline: OutlineCircleStackIcon, solid: SolidCircleStackIcon },
  beaker: { outline: OutlineBeakerIcon, solid: SolidBeakerIcon },
  'document-plus': { outline: OutlineDocumentPlusIcon, solid: SolidDocumentPlusIcon },
  signal: { outline: OutlineSignalIcon, solid: SolidSignalIcon },
  ticket: { outline: OutlineTicketIcon, solid: SolidTicketIcon },
  key: { outline: OutlineKeyIcon, solid: SolidKeyIcon },
  'chevron-left': { outline: OutlineChevronLeftIcon, solid: SolidChevronLeftIcon },
  'chevron-double-left': {
    outline: OutlineChevronDoubleLeftIcon,
    solid: SolidChevronDoubleLeftIcon
  },
  'chevron-double-right': {
    outline: OutlineChevronDoubleRightIcon,
    solid: SolidChevronDoubleRightIcon
  },
  'chevron-up-down': { outline: OutlineChevronUpDownIcon, solid: SolidChevronUpDownIcon },
  'ellipsis-vertical': { outline: OutlineEllipsisVerticalIcon, solid: SolidEllipsisVerticalIcon },
  'adjustments-vertical': {
    outline: OutlineAdjustmentsVerticalIcon,
    solid: SolidAdjustmentsVerticalIcon
  },
  funnel: { outline: OutlineFunnelIcon, solid: SolidFunnelIcon },
  'funnel-slash': { outline: OutlineFunnelSlashIcon, solid: OutlineFunnelSlashIcon },
  document: { outline: OutlineDocumentIcon, solid: SolidDocumentIcon },
  'shield-check': { outline: OutlineShieldCheckIcon, solid: SolidShieldCheckIcon },
  // Aliases for PascalCase icon names
  ArrowLeftIcon: { outline: ArrowLeftIcon, solid: ArrowLeftIcon },
  ExclamationTriangleIcon: {
    outline: OutlineExclamationTriangleIcon,
    solid: SolidExclamationTriangleIcon
  },
  InformationCircleIcon: {
    outline: OutlineInformationCircleIcon,
    solid: SolidInformationCircleIcon
  },
  AdjustmentsHorizontalIcon: {
    outline: AdjustmentsHorizontalIcon,
    solid: AdjustmentsHorizontalIcon
  },
  AdjustmentsVerticalIcon: {
    outline: OutlineAdjustmentsVerticalIcon,
    solid: SolidAdjustmentsVerticalIcon
  },
  CheckCircleIcon: { outline: OutlineCheckCircleIcon, solid: SolidCheckCircleIcon },
  DocumentTextIcon: { outline: OutlineDocumentTextIcon, solid: SolidDocumentTextIcon },
  FunnelIcon: { outline: OutlineFunnelIcon, solid: SolidFunnelIcon },
  DocumentIcon: { outline: OutlineDocumentIcon, solid: SolidDocumentIcon },
  ShieldCheckIcon: { outline: OutlineShieldCheckIcon, solid: SolidShieldCheckIcon },
  CheckIcon: { outline: OutlineCheckIcon, solid: SolidCheckIcon },
  SignalIcon: { outline: OutlineSignalIcon, solid: SolidSignalIcon },
  // Aliases for kebab-case names that match existing imported icons
  'arrow-left': { outline: ArrowLeftIcon, solid: ArrowLeftIcon },
  'code-bracket': { outline: OutlineCodeBracketIcon, solid: SolidCodeBracketIcon },
  'magnifying-glass': { outline: MagnifyingGlassIcon, solid: MagnifyingGlassIcon },
  'arrow-path': { outline: ArrowPathIcon, solid: ArrowPathIcon },
  exclamationTriangle: {
    outline: OutlineExclamationTriangleIcon,
    solid: SolidExclamationTriangleIcon
  },
  info: { outline: OutlineInformationCircleIcon, solid: SolidInformationCircleIcon },
  // Missing icon aliases
  clipboard: { outline: ClipboardIcon, solid: ClipboardIcon },
  'cloud-arrow-up': { outline: OutlineCloudArrowUpIcon, solid: SolidCloudArrowUpIcon },
  'archive-box': { outline: OutlineArchiveBoxIcon, solid: SolidArchiveBoxIcon },
  MagnifyingGlassIcon: { outline: MagnifyingGlassIcon, solid: MagnifyingGlassIcon },
  PlusIcon: { outline: OutlinePlusIcon, solid: SolidPlusIcon },
  KeyIcon: { outline: OutlineKeyIcon, solid: SolidKeyIcon },
  // Additional aliases resolved locally instead of falling back to a
  // (nonexistent) /icons/{name}.svg request
  informationCircle: { outline: OutlineInformationCircleIcon, solid: SolidInformationCircleIcon },
  xMark: { outline: XMarkIcon, solid: XMarkIcon },
  'x-mark': { outline: XMarkIcon, solid: XMarkIcon },
  'x-circle': { outline: XCircleIcon, solid: XCircleIcon },
  GlobeAltIcon: { outline: GlobeAltIcon, solid: SolidGlobeAltIcon },
  'globe-alt': { outline: GlobeAltIcon, solid: SolidGlobeAltIcon },
  'shield-exclamation': {
    outline: OutlineShieldExclamationIcon,
    solid: SolidShieldExclamationIcon
  },
  server: { outline: ServerIcon, solid: SolidServerIcon },
  cpu: { outline: CpuChipIcon, solid: SolidCpuChipIcon },
  // Names used by admin pages and agent defaults that had no entry and fell
  // back to a 404 on /icons/{name}.svg
  ClockIcon: { outline: ClockIcon, solid: SolidClockIcon },
  BoltIcon: { outline: BoltIcon, solid: SolidBoltIcon },
  robot: { outline: CpuChipIcon, solid: SolidCpuChipIcon },
  inbox: { outline: OutlineInboxIcon, solid: SolidInboxIcon },
  bell: { outline: OutlineBellIcon, solid: SolidBellIcon },
  megaphone: { outline: OutlineMegaphoneIcon, solid: SolidMegaphoneIcon },
  lightbulb: { outline: OutlineLightBulbIcon, solid: SolidLightBulbIcon },
  'star-solid': { outline: SolidStarIcon, solid: SolidStarIcon },
  'alert-triangle': {
    outline: OutlineExclamationTriangleIcon,
    solid: SolidExclamationTriangleIcon
  },
  loader: { outline: ArrowPathIcon, solid: ArrowPathIcon },
  spinner: { outline: ArrowPathIcon, solid: ArrowPathIcon },
  envelope: { outline: OutlineEnvelopeIcon, solid: SolidEnvelopeIcon },
  photograph: { outline: PhotoIcon, solid: SolidPhotoIcon },
  'musical-note': { outline: MusicalNoteIcon, solid: SolidMusicalNoteIcon },
  MusicalNoteIcon: { outline: MusicalNoteIcon, solid: SolidMusicalNoteIcon },
  lock: { outline: LockClosedIcon, solid: SolidLockClosedIcon },
  'lock-closed': { outline: LockClosedIcon, solid: SolidLockClosedIcon },
  pin: { outline: MapPinIcon, solid: SolidMapPinIcon },
  ban: { outline: NoSymbolIcon, solid: SolidNoSymbolIcon },
  'book-open': { outline: BookOpenIcon, solid: SolidBookOpenIcon },
  'document-chart-bar': { outline: DocumentChartBarIcon, solid: SolidDocumentChartBarIcon },
  'hand-raised': { outline: HandRaisedIcon, solid: SolidHandRaisedIcon },
  'arrows-right-left': { outline: ArrowsRightLeftIcon, solid: SolidArrowsRightLeftIcon },
  'arrows-pointing-out': { outline: ArrowsPointingOutIcon, solid: SolidArrowsPointingOutIcon },
  'arrows-pointing-in': { outline: ArrowsPointingInIcon, solid: SolidArrowsPointingInIcon },
  cube: { outline: CubeIcon, solid: SolidCubeIcon },
  'squares-2x2': { outline: Squares2X2Icon, solid: SolidSquares2X2Icon },
  'stop-circle': { outline: StopCircleIcon, solid: SolidStopCircleIcon },
  'user-group': { outline: UserGroupIcon, solid: SolidUserGroupIcon },
  printer: { outline: PrinterIcon, solid: SolidPrinterIcon },
  workflow: { outline: BoltIcon, solid: SolidBoltIcon },
  'cursor-text': { outline: CursorArrowRaysIcon, solid: SolidCursorArrowRaysIcon },
  'speaker-wave': { outline: SpeakerWaveIcon, solid: SolidSpeakerWaveIcon },
  pause: { outline: PauseIcon, solid: SolidPauseIcon },
  stop: { outline: StopIcon, solid: SolidStopIcon }
};

const sizeClasses = {
  xs: 'w-3 h-3',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
  xl: 'w-8 h-8',
  '2xl': 'w-12 h-12'
};

// Check if a value is a direct path or URL (not a short icon name)
const isDirectPath = value => {
  if (!value || typeof value !== 'string') return false;
  if (value.startsWith('/') || value.startsWith('http://') || value.startsWith('https://'))
    return true;
  if (/\.(svg|png|jpe?g|webp)$/i.test(value)) return true;
  return false;
};

// Validate that a URL is safe for use in img src (no javascript:, data:, vbscript:, etc.)
const isSafeImgSrc = url => {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('/') || url.startsWith('./') || url.startsWith('../')) return true;
  if (url.startsWith('http://') || url.startsWith('https://')) return true;
  return false;
};

function Icon({ name, size = 'md', className = '', solid = false, title, ...rest }) {
  const [imgError, setImgError] = useState(false);

  // Handle undefined, null, or empty names
  if (!name || typeof name !== 'string') {
    return null;
  }

  const iconEntry = iconMap[name];
  if (iconEntry) {
    const IconComponent = solid ? iconEntry.solid : iconEntry.outline;
    return (
      <IconComponent
        className={`${sizeClasses[size] || sizeClasses.md} ${className}`}
        title={title}
        {...rest}
      />
    );
  }

  // Don't try to load external SVGs for undefined or invalid names
  if (imgError || name === 'undefined' || name === 'null') {
    return null;
  }

  // Direct paths/URLs are used as-is; short names resolve to /icons/{name}.svg
  const iconPath = isDirectPath(name) ? name : `icons/${name}.svg`;
  // One of the npm package's own files (<ihub-app>): the host's bundler made
  // its URL, possibly a `data:` URL, so it is not checked like a configured one.
  const packagedSrc = getPackageAssetUrl(iconPath);
  const iconSrc = packagedSrc ?? buildAssetUrl(iconPath);

  if (!packagedSrc && !isSafeImgSrc(iconSrc)) {
    return null;
  }

  return (
    <img
      src={iconSrc}
      alt={title || name}
      onError={() => setImgError(true)}
      className={`${sizeClasses[size] || sizeClasses.md} ${className}`}
      title={title}
      {...rest}
    />
  );
}

export default Icon;
