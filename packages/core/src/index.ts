export { VERSION } from './version.js';

export type {
  ActivityCheck,
  Clock,
  Hasher,
  Identifiers,
  Logger,
  Platform,
  Matcher,
  ProfanityFilter,
  MuteRow,
  NoticeKind,
  NoticeRow,
  RawWho,
  ReportActivity,
  WebhookKeyReservation,
  DecisionRow,
  DiscordThreadRow,
  NoAutomationRow,
  AiActionPatch,
  AiActionRow,
  AiActionState,
  ReportCategory,
  ReportExcerptLine,
  ReportEntity,
  ReportListQuery,
  ReportRecord,
  SanctionKind,
  SanctionListQuery,
  SanctionRow,
  SanctionTargetType,
  ReporterDecision,
  ReporterOutcomeRow,
  AiCallUsage,
  AiErrorKind,
  AiExampleRow,
  AiGateRow,
  AiOutcomeDetail,
  AiOutcomeInsert,
  AiOutcomeRow,
  AiReadDone,
  AiReadPending,
  AiReadRow,
  AiReadStatus,
  AiReserveResult,
  AiStatsRow,
  AiVerdict,
  ReporterTally,
  ClaimAttempt,
  ClaimMode,
  ClaimRow,
  OpenReportQuery,
  ReasonRow,
  SignalRow,
  EvidenceSnapshotRow,
  BotCause,
  GameEventInput,
  GameListQuery,
  GameListRequest,
  GameRow,
  GameSeatHolder,
  GameSeatRow,
  GameStart,
  SeatActivity,
  SeatOutReason,
  StaffGameChat,
  StaffGameRecord,
  StaffGameSeat,
  StaffGameSummary,
  StoredGameEvent,
  SignalSourceRow,
  AppealRow,
  BlockedNameRow,
  ConductLevel,
  Source,
  SetupState,
  Store,
  SubjectId,
  SubjectIdKind,
  SubjectIdRecord,
  StoredReport,
  StrikeRow,
  OverturnInput,
  SubjectRecord,
  FilterHitRow,
  ReportOrigin,
  ChatDayRow,
  PaceStateRow,
  CommentRow,
  InsightRow,
  ReportComment,
} from './types.js';
export { CLAIM_TTL_MS, COMMENTS_PER_REPORT_MAX, CONDUCT_LEVELS, SETTLE_LANES, SETTLE_MODES } from './types.js';
export { SETTLE_CODES } from './settle/plan.js';
export type { SettleCode } from './settle/plan.js';
export type { SettleNeed } from './settle/numbers.js';
export type { SettleOptions, SettleRecordOptions } from './settle/options.js';
export type { SettleError, SettleFacade, SettleLaneStatus, SettleResult, SettleStatus } from './settle/service.js';
export type { SettleCounts, SettleLane, SettleLaneRow, SettleMode, SettleRow, SettleState } from './types.js';
export {
  CaseDesk,
  CLAIM_BUSY_TRIES,
  VIEWING_PER_ACTOR_MAX,
  REASON_LABEL_MAX,
  REASON_TEXT_MAX,
  REASONS_MAX,
  ReasonBook,
  ReasonError,
  SIGNAL_BOOST_SCAN_MAX,
  ViewingPresence,
  VIEWING_TTL_MS,
} from './team.js';
export type { CaseClaim, ClaimOutcome, NextCase } from './team.js';
export { hashWho, makeHasher } from './hasher.js';
export { maskSpans, type MaskSpan } from './mask.js';
export { SubjectIndex } from './subjects.js';
export {
  EVIDENCE_MAX_AGE_MS,
  EVIDENCE_MAX_LINES,
  EvidenceBuffer,
  RoomRoster,
} from './evidence.js';
export type { EvidenceBufferOptions, EvidenceLine } from './evidence.js';
export {
  applySanction,
  refCode,
  revokeSanction,
  GAP_NOTE_MAX,
  MAX_SANCTION_DURATION_MS,
  SANCTION_KINDS,
  SanctionError,
  normalizeRefCode,
  SANCTION_SOURCES,
  SanctionIndex,
  validateSanctionInput,
} from './sanctions.js';
export type { ActiveSanction, RevokeWithin, SanctionInput, WrittenSanction } from './sanctions.js';
export { MAX_MUTES_PER_VIEWER, MUTE_TTL_MS, MuteService } from './mutes.js';
export type { MuteOutcome } from './mutes.js';
export {
  REPEAT_LOOKBACK_MS,
  REPEAT_RESTRICT_MS,
  STRIKE_FIRST_RESTRICT_MS,
  STRIKE_WINDOW_MS,
  STRIKES_TO_RESTRICT,
  StrikeService,
} from './strikes.js';
export type { StrikeDecision } from './strikes.js';
export { slidingWindow } from './rateLimit.js';
export type { SlidingWindow } from './rateLimit.js';
export { ChatService } from './chat.js';
export type { ChatResult, ChatServiceDeps, RefuseReason, RestrictedAnswer, RoomChatRules } from './chat.js';
export { CONTEXT_SECTIONS, checkRoomTags, checkScope, isContextName, isScopeLabel, MAX_CONTEXTS, MAX_ROOM_TAGS, MAX_SCOPE_LABELS, overriddenSections, resolveContexts, ROOM_TAG_KEYS, scopeOfTags } from './contexts.js';
export type { ContextChat, ContextSection, ContextSettings, EffectiveContext, ResolvedContext, ResolvedContexts } from './contexts.js';
export { checkPhraseBooks, MAX_PHRASE_BOOKS, MAX_PHRASES_PER_BOOK, PHRASE_GROUP_MAX, PHRASE_TEXT_MAX, PhraseBookError } from './phrases.js';
export type { Phrase, PhraseBook, PhraseBooks } from './phrases.js';
export {
  REPORT_CATEGORIES,
  REPORT_NOTE_MAX,
  AFTER_LINES_MAX,
  AFTER_LINES_WINDOW_MS,
  REPORTS_PER_DAY,
  ReportService,
  SUSPEND_AFTER,
  SUSPEND_WINDOW_MS,
} from './reports.js';
export { REPORT_DETAIL_WINDOW_MS } from './reports.js';
export type {
  AfterGameReportInput,
  AfterGameWho,
  AfterReportInput,
  AfterReportLine,
  AfterWho,
  ReportCounts,
  ReportDetailInput,
  ReportDetailRefusal,
  ReportDetailResult,
  ReportInput,
  ReportRefusal,
  ReportResult,
  ReportServiceDeps,
  SystemReportInput,
  SystemReportResult,
} from './reports.js';
export {
  canonicalReasonId,
  checkOfReason,
  DEFAULT_REPORT_FLOW,
  DEFAULT_REPORT_REASONS,
  DEFAULT_REPORT_THANKS,
  defaultReporting,
  EVIDENCE_KINDS,
  evidenceKindOf,
  evidenceOfReason,
  evidenceOfRule,
  findReason,
  isEvidenceKind,
  isEvidenceLabel,
  isReasonId,
  isReportCheck,
  legacyCategoryOf,
  LEGACY_REASON_ALIASES,
  MAX_REASON_RULES,
  MAX_REPORT_REASONS,
  OTHER_REASON_ID,
  playerReporting,
  reasonLabel,
  reasonOfCategory,
  REPORT_AFTER_WINDOW_DEFAULT_MS,
  REPORT_AFTER_WINDOW_MAX_MS,
  REPORT_AFTER_WINDOW_MIN_MS,
  REPORT_CHECKS,
  REPORT_EVIDENCE_LABEL_DEFAULT,
  REPORT_EVIDENCE_LABEL_MAX,
  REPORT_EVIDENCE_URL_MAX,
  REPORT_FLOWS,
  suggestedRule,
} from './reporting.js';
export type {
  EvidenceKind,
  PlayerReporting,
  ReportCheck,
  ReportFlow,
  ReportingSettings,
  ReportReason,
  ReportReasonInput,
  ResolvedReporting,
} from './reporting.js';
export {
  decodeReportCursor,
  encodeReportCursor,
  listStaffReports,
  REPORT_PAGE_DEFAULT,
  REPORT_PAGE_MAX,
  ReportQueryError,
  staffReport,
} from './staffReports.js';
export type { ReportPage, ReportQuery, StaffReport } from './staffReports.js';
export {
  BLOCKED_DAYS,
  BLOCKED_MAX,
  PERSON_SANCTIONS_MAX,
  SANCTION_PAGE_DEFAULT,
  SANCTION_PAGE_MAX,
  SanctionQueryError,
  isSanctionActive,
  sanctionGroupView,
} from './staffViews.js';
export { AUTOMATION_CODES } from './automation.js';
export type { AutomationCode, AutomationFacade, AutomationMark } from './automation.js';
export { BULK_DISMISS_MAX, BULK_REPORTER_SCAN_MAX } from './dismissMany.js';
export type { DismissManyInput, DismissManyResult, DismissScope } from './dismissMany.js';
export {
  RANK_DOWN_SCAN_MAX,
  REPORTER_ACCURACY_BATCH_MAX,
  REPORTER_ACCURACY_MIN_DECIDED,
  REPORTER_ACCURACY_WINDOW_MS,
  REPORTER_FALSE_RATE_HABITUAL,
  REPORTER_FALSE_RATE_NOTICEABLE,
  REPORTER_RANK_LAPSE_MS,
  reporterAccuracyFor,
  summarizeOutcomes,
} from './reporterAccuracy.js';
export type { ReporterAccuracy } from './reporterAccuracy.js';
export type {
  BlockedDays,
  BlockedItem,
  BlockedNameItem,
  PersonSanctionView,
  ReporterRecord,
  SanctionGroupView,
  SanctionListInput,
  SanctionPage,
  ScopedHistory,
} from './staffViews.js';
export {
  AUDIT_ACTIONS,
  AUDIT_PAGE_MAX,
  AUDIT_REASON_MAX,
  AUDIT_TARGET_TYPES,
  AuditQueryError,
  gameAuditRef,
  isValidAuditActor,
  roomAuditRef,
  ROLES,
} from './audit.js';
export type {
  AuditAction,
  AuditItem,
  AuditDetail,
  AuditListQuery,
  AuditPage,
  AuditQuery,
  AuditRecordInput,
  AuditRow,
  AuditTarget,
  AuditTargetType,
  Role,
} from './audit.js';
export { resolveLandingOptions } from './appealLink.js';
export type { LandingOptions } from './appealLink.js';
export { errorClass, safeWarn } from './log.js';
export { DoorService } from './doors.js';
export { CaseWorkflow } from './caseWorkflow.js';
export { evidenceLink } from './reporting.js';
export { SURGE_MAX_REPORTERS, SURGE_MAX_REPORTS, surgeOf } from './surge.js';
export type { ReportSurge } from './surge.js';
export type { ReportEvidence, ReportGame } from './staffReports.js';
export { computeInsights, INSIGHTS_DAYS, INSIGHTS_MIN_DECIDED, INSIGHTS_MIN_URGENT, INSIGHTS_READ_DAYS, INSIGHTS_ROW_CAP } from './insights.js';
export type { InsightsBacklog, InsightsDays, InsightsResult } from './insights.js';
export { COMMENT_MAX, CommentService, hasWorkflowMethods } from './commentService.js';
export {
  GAME_STORE_METHODS,
  SNAPSHOT_STORE_METHODS,
  StoreCapabilityError,
  URGENT_STORE_METHODS,
  hasGameMethods,
  hasSnapshotMethods,
  hasUrgentMethods,
  missingGameMethods,
  missingSnapshotMethods,
  missingUrgentMethods,
} from './storeCapability.js';
export { gameSeatOutcome, holderAt } from './gameOutcome.js';
export { analyseActivity, computeActivityCheck, connectedThrough, seatActivity } from './activityCheck.js';
export type { ActivitySettings } from './activityCheck.js';
// Game records (0.4.0): the profile's `games` section (code only) and the id grammars `cw.games` checks. The service itself is loaded on demand (./gameService.js) and is not exported.
export {
  GAME_BLIP_MS_DEFAULT,
  GAME_EVENTS_MAX,
  GAME_IDLE_MS_DEFAULT,
  GAME_KINDS_MAX,
  GAME_MIN_CHECK_MS_DEFAULT,
  GAME_MIN_PEOPLE_DEFAULT,
  GAME_REASONS_MAX,
  GAME_SEATS_MAX,
  GAME_SETTLE_EXTRA_MS,
  GAME_SUPPORT_IDLE_MS_DEFAULT,
  gameKindOf,
  gameReasonLabel,
  isGameId,
  isGameReason,
  isGameRef,
  resolveGames,
} from './games.js';
export type { GameKindSpec, GameSettings, ResolvedGames } from './games.js';
export type { ClearEscalationResult, CommentRemoveResult, CommentResult, EscalateResult } from './commentService.js';
export type { CaseMarkResult } from './caseWorkflow.js';
export type { DoorKind, DoorRefusal, DoorServiceDeps } from './doors.js';
export { checkRetentionFloors, purge, RETENTION_DEFAULTS } from './retention.js';
// Desk, safety and room settings: the three profile sections of the urgent-lane and rooms release, all defaulted.
export { resolveDesk } from './desk.js';
export type { DeskSettings, ResolvedDesk, SurgeSettings } from './desk.js';
export {
  DEFAULT_SAFETY_GUIDANCE,
  resolveSafety,
  SAFETY_CONTACT_MAX,
  SAFETY_DETAIL_MAX,
  SAFETY_GUIDANCE_MAX,
  SAFETY_LABEL_MAX,
  SAFETY_RESOURCES_MAX,
  SAFETY_URL_MAX,
} from './safety.js';
export type { ResolvedSafety, SafetyResource, SafetyResourceInput, SafetySettings } from './safety.js';
export { ROOM_MODES, resolveRooms } from './roomSettings.js';
export type { EmergencySettings, ProbationSettings, ResolvedRooms, RoomMode, RoomsSettings, UnknownAge } from './roomSettings.js';
export type { RoomModeState } from './roomModes.js';
export { WEBHOOK_KEY_TTL_MS } from './types.js';
export { HOLD_CODES, isHoldCode } from './legal.js';
export type { HeldSet, HoldCode, HoldRow } from './legal.js';
export { PRIVACY_DISCLAIMER } from './privacyService.js';
export type { PrivacyRefusal, PrivacyService, PrivacyStatement } from './privacyService.js';
export { BUNDLE_DISCLAIMER } from './legalService.js';
export type { BundlePerson, EvidenceBundle, HoldResult, LegalService } from './legalService.js';
export { CANONICALIZATION, canonicalJson, signBundle, verifyBundle } from './canonical.js';
export type { BundleIntegrity } from './canonical.js';
export {
  ERASED_LINE,
  EXPORT_SECTION_MAX,
  NO_PERSON_JSON_COLUMNS,
  NO_PERSON_TABLES,
  NO_SUBJECT_COLUMNS,
  PRIVACY_CATEGORIES,
  PRIVACY_REGISTRY,
  erasedReporter,
  isNonPersonReporter,
  isRestrictingKind,
  registrySubjectColumns,
} from './privacy.js';
export type {
  EraseMode,
  ErasePlan,
  ErasePreview,
  ErasureCounts,
  ErasureReceipt,
  ErasureRemoved,
  ErasureRow,
  PrivacyCategory,
  PrivacyClock,
  PrivacyExport,
  PrivacyRule,
  SubjectExport,
} from './privacy.js';
export type { PurgeResult, RetentionPolicy } from './retention.js';
export {
  ExcerptError,
  MESSAGE_NOTICE_KINDS,
  NOTICE_EXCERPT_MAX,
  NOTICE_RECORD_WINDOW_MS,
  NoticeService,
  ownLineIdsByPerson,
  ownLines,
} from './notices.js';
export type {
  ExcerptErrorCode,
  MessageNoticeKind,
  MessageNoticeOptions,
  NoticeCreateOptions,
  NoticeServiceDeps,
  PlayerNotice,
  SanctionNoticeInput,
} from './notices.js';
export { NOTICE_EXPLANATIONS, defaultExplanation, isExplanationId } from './explanations.js';
export type { ExplanationId } from './explanations.js';
export type { NoticeDelivery, NoticeDeliveryOptions } from './delivery.js';
export { KIT_EVENT_TYPES } from './events.js';
export type { InsightsDigest, KitEvent, KitEventOf, KitListener, StaffRef, Subscribe } from './events.js';
export { createChatwarden } from './chatwarden.js';
export type { Chatwarden, ChatwardenOptions, GapRow, PersonLinks } from './chatwarden.js';
export {
  CATEGORY_TO_RULE,
  CommunityRules,
  defineRules,
  parseRuleRef,
  rulesPolicyText,
  RulesError,
  STARTER_RULES,
  starterRules,
} from './rules.js';
export type { CommunityRule, RuleRef } from './rules.js';
export { GUIDE_SECTIONS, agentBrief, bindDocuments, codeOfConduct, moderatorGuide, policyJson } from './documents.js';
export type {
  CodeOfConductOptions,
  DocumentFormat,
  DocumentPolicy,
  Documents,
  GuideSection,
  ModeratorGuideOptions,
  PolicyJson,
} from './documents.js';
export { LIMITS_DEFAULTS, resolveLimits } from './limits.js';
export type { Limits, LimitsInput } from './limits.js';
export {
  actionStep,
  DEFAULT_AREA_RULES,
  DEFAULT_SEVERE_RULES,
  HISTORY_LOOKBACK_MS,
  historyOf,
  LADDER_TABLE,
  lengthLabel,
  outcomeLabel,
  recordStep,
  suggest,
} from './ladder.js';
export type { ActionRecord, LadderCell, LadderRow, LadderStep, Suggestion, SuggestContext, SignalHit } from './ladder.js';
export {
  DECISION_EVIDENCE_MAX,
  DECISION_REASON_MAX,
  DecisionService,
  NO_ACTION_DEFAULT_REASON,
  decisionKey,
  isDefaultNoActionReason,
  revokeAndWithdraw,
} from './decide.js';
export type {
  DecisionAction,
  DecisionAiEcho,
  DecisionGroup,
  DecisionInput,
  DecisionResult,
  DecisionServiceDeps,
  RevokeDeps,
} from './decide.js';
export {
  applyPolicyLayer,
  changedSections,
  DEFAULT_DURATIONS,
  defineProfile,
  layerSections,
  MAX_DURATION_MS,
  MAX_DURATIONS,
  MAX_AI_CONTEXT,
  MAX_GUIDELINE_OUTCOME,
  MAX_RULE_LIST,
  MAX_TIER_DESCRIPTION,
  MAX_TIER_EXAMPLE,
  MAX_TIER_EXAMPLES,
  MAX_TIER_TITLE,
  MAX_WINDOW_DAYS,
  AI_DAILY_CALLS_DEFAULT,
  AI_DAILY_CALLS_MAX,
  POLICY_SECTIONS,
  PRESETS,
  ProfileError,
  resolveProfile,
  validateProfile,
} from './profile.js';
// The moderation principles block of the AI prompt (tiers and team notes, screened and capped) and what it leaves out.
export { PRINCIPLES_BLOCK_MAX, PRINCIPLES_LINE_MAX, promptPrinciples } from './principles.js';
export type { PromptExcluded, PromptPrinciples } from './principles.js';
// The recommended setup: what kind of game this is, and the starting layer for it.
export { CREATOR_TEAM_NOTE, GAME_KINDS, GAME_PRESET, isGameKind, recommendFor } from './recommend.js';
export type { GameKind, Recommendation } from './recommend.js';
// Team notes: staff-only working guidance, each optionally tied to a Community Rule.
export { TEAM_NOTE_MAX, TEAM_NOTES_MAX } from './teamNotes.js';
export type { TeamNote } from './teamNotes.js';
// Pace settings: slow mode, burst limit and repeat refusal, all off until set.
export { DUPLICATE_MIN_CHARS, DUPLICATE_RECENT, mergePace, PACE_KEYS_MAX, PACE_REASONS, PACE_SUGGESTIONS, resolvePace } from './pace.js';
export type { PaceReason, PaceSettings, ResolvedPace } from './pace.js';
// Chat filter settings: links, personal info, phrases and caps or repeats, each with an action and a Community Rule, all off until set.
export {
  checkFilterRules,
  checkFilters,
  FILTER_ACTIONS,
  FILTER_LIMITS,
  FILTER_RULE_DEFAULTS,
  FILTER_SUGGESTIONS,
  filterRulePaths,
  filtersActive,
  mergeFilters,
  overlayFilters,
  PERSONAL_KINDS,
  RATIO_DEFAULTS,
  resolveFilters,
  SHARED_HOSTING_SUFFIXES,
} from './filters.js';
export type {
  FilterAction,
  FilterPatch,
  FilterSettings,
  LinkSettings,
  PersonalInfoSettings,
  PersonalKind,
  PhraseRuleSettings,
  RatioSettings,
  ResolvedFilters,
  ResolvedLinks,
  ResolvedPersonalInfo,
  ResolvedPhraseRule,
  ResolvedRatio,
} from './filters.js';
export type { FilterCheckResult, FilterCheckRule, FilterHit, FilterHitKind, FilterRefusal, FilterTestResult, FilterVerdict } from './filters/engine.js';
export type { FilterKeyCounts, FilterStats } from './filters/counters.js';
export type { FilterSpan } from './filters/fold.js';
// Appeals and names settings: off until set (names masking in the hub is the one default-on setting).
export { APPEAL_OUTCOMES, APPEAL_RATE_ELEVATED, APPEAL_RATE_HIGH, APPEAL_REASON_CODES, APPEAL_REASON_DEFAULT, APPEAL_REASONS, APPEAL_STATEMENT_MAX, APPEAL_STATS_MIN_SANCTIONS, normalizeStatement, resolveAppeals, SANCTION_KIND_ORDER, statementLength } from './appeals.js';
export type { AppealCase, AppealCaseResult, AppealCause, AppealDecideResult, AppealDecision, AppealDetail, AppealFileResult, AppealOutcome, AppealPage, AppealReasonCode, AppealRuleStats, AppealStats, AppealSummary, AppealRefusal, AppealSettings, AppealStatus, PlayerAppeal, ResolvedAppeals } from './appeals.js';
export { LINK_SYSTEMS } from './links.js';
export type { LinkRow, LinkSystem } from './links.js';
export { checkNameRules, DEFAULT_RESERVED_RULE, MAX_RESERVED_ENTRIES, NAME_ALLOW_MAX, NAME_ENTRY_MAX, NAME_ENTRY_MIN, resolveNames } from './names.js';
export type { NameCheckResult, NameKind, NameReason, NameSettings, ResolvedNames } from './names.js';
// Signals: kinds a game declares, the guards, and the feeds that say where counts may be read.
export {
  BUILTIN_SIGNAL_KINDS,
  checkSignalFeeds,
  kindSpecOf,
  pruneSignalFeeds,
  resolveSignals,
  SIGNAL_KIND_PATTERN,
  SIGNAL_KINDS_MAX,
  SIGNAL_WINDOW_DAYS_MAX,
} from './signals.js';
export { countSignals, evaluateThreshold } from './signalCounts.js';
export type { SignalRefusal } from './signalService.js';
export type { CountContext, ThresholdResult } from './signalCounts.js';
export type {
  ResolvedSignalGuards,
  ResolvedSignalKind,
  ResolvedSignals,
  SignalCount,
  SignalDropReason,
  SignalFeeds,
  SignalGuards,
  SignalInput,
  BuiltinSignalKind,
  SignalKindSpec,
  SignalKindView,
  SignalParty,
  SignalPolarity,
  SignalSettings,
  SignalThreshold,
} from './signals.js';
export { POLICY_REFRESH_MS, PREVIEW_SAMPLES } from './policy.js';
export type {
  PolicyDropped,
  PolicyLimits,
  PolicyPreview,
  PolicySaveContext,
  PolicySaveResult,
  PolicySetup,
  PolicyState,
  PreviewOutcome,
  PreviewSample,
} from './policy.js';
export type {
  DeepPartial,
  GuidelineCover,
  GuidelineTier,
  LevelDescription,
  AISettings,
  ModerationProfile,
  ModerationProfileBase,
  Outcome,
  PolicyCell,
  PolicyLadderRow,
  PolicyGuidelinesWhole,
  PolicyLayer,
  PolicySection,
  PresetName,
  ProfanityConfig,
  ProfileInput,
  ProfileOverrides,
  ResolvedProfile,
  RulesFlavour,
} from './profile.js';

// AI levels 1 and 2: the provider-free contract. Kept apart from the rest so a bundler can drop it.
export { AI_CONFIRM_PROMPT_VERSION, AI_PROMPT_VERSION, AIError } from './ai/types.js';
export { confirmAgrees } from './ai/confirm.js';
export { AI_ACT_MAX_AGE_MS, capsOk, dueAt, isHeldBack, preFilter } from './ai/actPlan.js';
export type { ActFacts, ActStep, CapUse, HoldbackHasher } from './ai/actPlan.js';
export type { ActionProposer, AiActionProposal, AiActRefusal, AiActResult } from './ai/types.js';
export type { AbortSignalLike, AIExample, AIExampleInput, AIPerson, AIRead, AIReadInput, AIReadResult, AISignal, AIStoredRead, AIUsage, ModerationAI } from './ai/types.js';
export { AI_OUTPUT_SCHEMA } from './ai/schema.js';
export { validateAIOutput } from './ai/validate.js';
export type { AIValidation, AIValidationContext } from './ai/validate.js';
export { AI_ACT_KINDS, AI_MAX_KIND, AI_MAX_PREFILL_MS, AICeilingError, assertWithinCeilings, automationAllowed, isAllowedKind, stepWithinActCeilings } from './ai/ceilings.js';
export { redactNote, redactText } from './ai/redact.js';
export { chooseLines, redactReportNote } from './ai/lines.js';
export type { ChosenLine, ChosenLines } from './ai/lines.js';
export { aiPolicyText, buildAIInput, PROMPT_VERSION, usedExampleIds } from './ai/prompt.js';
export type { BuildAIInputArgs } from './ai/prompt.js';
export { inputHash } from './ai/hash.js';
export { looksLikeInjection } from './ai/injection.js';
export { aiActorOf, AiService, READ_AGAIN_PER_MINUTE, SWEEP_BATCH, SWEEP_EVERY_MS } from './ai/service.js';
export { createInertAi } from './ai/inert.js';
export { ACT_WORD, AI_SHADOW_DAYS_BAND, AI_SHADOW_DAYS_DEFAULT } from './ai/acting.js';
export type { AiActingError, AiActingFacade, AiActingMode, AiActingResult, AiActingRow, AiActingState } from './ai/acting.js';
export { AI_ACT_CAPS_BANDS, AI_ACT_CAPS_DEFAULTS, checkActCaps } from './ai/caps.js';
export type { AiActCaps } from './ai/caps.js';
export { AI_ACT_CAP_DEFAULTS, AI_GATE_BANDS, AI_GATE_DEFAULTS, AI_RECENT_DAYS, checkGateConfig, evaluateCell, wilsonLower, wilsonUpper } from './ai/gates.js';
export type { AiAppealFacts, AiCellCounts, AiCellGate, AiCellVerdict, AiGateCheck, AiGateConfig, AiGateName } from './ai/gates.js';
export { reachOf } from './ai/reach.js';
export type { AiReach, ReachSuggest } from './ai/reach.js';
export type {
  AiActionsFacade,
  AiActionView,
  AiActOptions,
  AiBrief,
  AiFacade,
  AiGateCell,
  AiGatesView,
  AiOptions,
  AiReadAgain,
  AiReadView,
  AiStatsRuleView,
  AiStatsView,
  AiStatus,
  ConfirmEnd,
  SuggestionStep,
} from './ai/service.js';
export { createFakeModerationAI, fakeRead, FAKE_USAGE } from './ai/fake.js';
export type { FakeCallContext, FakeModerationAI, FakeScript, FakeStep } from './ai/fake.js';
export { agreementOf, compareSteps } from './ai/agreement.js';
export type { Agreement, HumanDecision, StepLike } from './ai/agreement.js';
export { AI_EXAMPLES_MIN } from './ai/casebook.js';
export type { AiOutcomeArgs, AiOutcomeHook } from './ai/casebook.js';
