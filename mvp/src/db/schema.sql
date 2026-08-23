-- =====================================================================
--  Annual Planning Hub - Database schema (SQLite dialect)
--  This mirrors the production Microsoft SQL Server model so the same
--  logical design serves both phases. Optimistic concurrency is handled
--  through the RowVersion integer column, bumped by the application layer.
-- =====================================================================

PRAGMA foreign_keys = ON;

-- ---------- Lookups -------------------------------------------------
CREATE TABLE IF NOT EXISTS StatusLookup (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Domain        TEXT NOT NULL,          -- e.g. 'PlanningCycle', 'Comment'
  Code          TEXT NOT NULL,
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  SortOrder     INTEGER NOT NULL DEFAULT 0,
  UNIQUE(Domain, Code)
);

CREATE TABLE IF NOT EXISTS PriorityLookup (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Code          TEXT NOT NULL UNIQUE,
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Weight        INTEGER NOT NULL DEFAULT 0
);

-- ---------- Identity & RBAC ----------------------------------------
CREATE TABLE IF NOT EXISTS Roles (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Code          TEXT NOT NULL UNIQUE,   -- SYSTEM_ADMIN, PLANNING_ADMIN, ...
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Description   TEXT,
  IsSystem      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS Permissions (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Code          TEXT NOT NULL UNIQUE,   -- e.g. 'cycle.manage', 'review.comment'
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Category      TEXT
);

CREATE TABLE IF NOT EXISTS RolePermissions (
  RoleId        INTEGER NOT NULL REFERENCES Roles(Id),
  PermissionId  INTEGER NOT NULL REFERENCES Permissions(Id),
  PRIMARY KEY (RoleId, PermissionId)
);

CREATE TABLE IF NOT EXISTS Sectors (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Code          TEXT NOT NULL UNIQUE,
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS Departments (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorId      INTEGER NOT NULL REFERENCES Sectors(Id),
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);

-- Two-level org under a sector: General Administration -> Administration
CREATE TABLE IF NOT EXISTS GeneralAdmins (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorId      INTEGER NOT NULL REFERENCES Sectors(Id),
  NameAr        TEXT NOT NULL,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS Admins (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  GeneralAdminId INTEGER NOT NULL REFERENCES GeneralAdmins(Id),
  NameAr        TEXT NOT NULL,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);

-- Key/value application settings (admin-controlled)
CREATE TABLE IF NOT EXISTS AppSettings (
  Key           TEXT PRIMARY KEY,
  Value         TEXT
);

CREATE TABLE IF NOT EXISTS Users (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  EmployeeId    TEXT UNIQUE,
  Username      TEXT NOT NULL UNIQUE,   -- AD sAMAccountName / dev login
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Email         TEXT NOT NULL,
  PasswordHash  TEXT,                   -- only used in LOCAL auth mode
  SectorId      INTEGER REFERENCES Sectors(Id),
  DepartmentId  INTEGER REFERENCES Departments(Id),
  IsActive      INTEGER NOT NULL DEFAULT 1,
  CreatedAt     TEXT NOT NULL DEFAULT (datetime('now')),
  UpdatedAt     TEXT
);

CREATE TABLE IF NOT EXISTS UserRoles (
  UserId        INTEGER NOT NULL REFERENCES Users(Id),
  RoleId        INTEGER NOT NULL REFERENCES Roles(Id),
  PRIMARY KEY (UserId, RoleId)
);

CREATE TABLE IF NOT EXISTS Sessions (
  Id            TEXT PRIMARY KEY,       -- random token
  UserId        INTEGER NOT NULL REFERENCES Users(Id),
  CreatedAt     TEXT NOT NULL DEFAULT (datetime('now')),
  ExpiresAt     TEXT NOT NULL,
  Ip            TEXT
);

-- ---------- Planning cycle -----------------------------------------
CREATE TABLE IF NOT EXISTS PlanningCycles (
  Id                INTEGER PRIMARY KEY AUTOINCREMENT,
  Name              TEXT NOT NULL,
  Year              INTEGER NOT NULL,
  StartDate         TEXT,
  SubmissionDeadline TEXT,
  ReviewDeadline    TEXT,
  OffsiteDate       TEXT,
  FinalApprovalDate TEXT,
  Status            TEXT NOT NULL DEFAULT 'DRAFT',
  IsDeleted         INTEGER NOT NULL DEFAULT 0,
  CreatedAt         TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy         INTEGER REFERENCES Users(Id),
  UpdatedAt         TEXT,
  UpdatedBy         INTEGER REFERENCES Users(Id),
  RowVersion        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS PlanningCycleSectors (
  Id                INTEGER PRIMARY KEY AUTOINCREMENT,
  PlanningCycleId   INTEGER NOT NULL REFERENCES PlanningCycles(Id),
  SectorId          INTEGER NOT NULL REFERENCES Sectors(Id),
  UNIQUE(PlanningCycleId, SectorId)
);

-- SectorPlan == the workspace of one sector inside one cycle (submission unit)
CREATE TABLE IF NOT EXISTS SectorPlans (
  Id                INTEGER PRIMARY KEY AUTOINCREMENT,
  PlanningCycleId   INTEGER NOT NULL REFERENCES PlanningCycles(Id),
  SectorId          INTEGER NOT NULL REFERENCES Sectors(Id),
  Status            TEXT NOT NULL DEFAULT 'DRAFT',  -- DRAFT, SUBMITTED, UNDER_REVIEW, RETURNED, APPROVED
  CurrentRound      INTEGER NOT NULL DEFAULT 0,
  RaisedToOwner     INTEGER NOT NULL DEFAULT 0,     -- coordinator raised it for the owner to approve
  SubmittedAt       TEXT,
  SubmittedBy       INTEGER REFERENCES Users(Id),
  ApprovedAt        TEXT,
  ApprovedBy        INTEGER REFERENCES Users(Id),
  CreatedAt         TEXT NOT NULL DEFAULT (datetime('now')),
  UpdatedAt         TEXT,
  UpdatedBy         INTEGER REFERENCES Users(Id),
  RowVersion        INTEGER NOT NULL DEFAULT 1,
  UNIQUE(PlanningCycleId, SectorId)
);

-- ---------- Strategy structure -------------------------------------
CREATE TABLE IF NOT EXISTS StrategicPillars (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  Code          TEXT,
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Description   TEXT,
  SortOrder     INTEGER NOT NULL DEFAULT 0,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS StrategicObjectives (
  Id            INTEGER PRIMARY KEY AUTOINCREMENT,
  PillarId      INTEGER NOT NULL REFERENCES StrategicPillars(Id),
  Code          TEXT,
  NameAr        TEXT NOT NULL,
  NameEn        TEXT NOT NULL,
  Description   TEXT,
  SortOrder     INTEGER NOT NULL DEFAULT 0,
  IsDeleted     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS StrategicKPIs (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  StrategicObjectiveId INTEGER NOT NULL REFERENCES StrategicObjectives(Id),
  Code                TEXT,
  NameAr              TEXT NOT NULL,
  NameEn              TEXT NOT NULL,
  MeasurementUnit     TEXT,
  IsDeleted           INTEGER NOT NULL DEFAULT 0
);

-- ---------- Annual objectives --------------------------------------
CREATE TABLE IF NOT EXISTS AnnualObjectives (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorPlanId        INTEGER NOT NULL REFERENCES SectorPlans(Id),
  SectorId            INTEGER NOT NULL REFERENCES Sectors(Id),
  Title               TEXT NOT NULL,
  Description         TEXT,
  OwnerUserId         INTEGER REFERENCES Users(Id),
  StrategicObjectiveId INTEGER REFERENCES StrategicObjectives(Id),
  StrategicKpiId      INTEGER REFERENCES StrategicKPIs(Id),
  Baseline            TEXT,
  AnnualTarget        TEXT,
  MeasurementUnit     TEXT,
  DueDate             TEXT,
  BusinessRationale   TEXT,
  ExpectedImpact      TEXT,
  Achieved            TEXT,
  Unit                TEXT,
  Polarity            TEXT DEFAULT 'ASC',   -- ASC | DESC
  Cumulative          INTEGER NOT NULL DEFAULT 0,
  Formula             TEXT,
  TargetRationale     TEXT,
  Q1Target            TEXT,
  Q2Target            TEXT,
  Q3Target            TEXT,
  Q4Target            TEXT,
  GeneralAdminId      INTEGER,
  AdminId             INTEGER,
  NeedsRevision       INTEGER NOT NULL DEFAULT 0,  -- flagged in a partial return
  Status              TEXT NOT NULL DEFAULT 'DRAFT',
  Origin              TEXT NOT NULL DEFAULT 'SECTOR',  -- PLANNING (assigned) | SECTOR (added)
  IsDeleted           INTEGER NOT NULL DEFAULT 0,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

-- ---------- Initiatives --------------------------------------------
CREATE TABLE IF NOT EXISTS Initiatives (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorPlanId        INTEGER NOT NULL REFERENCES SectorPlans(Id),
  SectorId            INTEGER NOT NULL REFERENCES Sectors(Id),
  AnnualObjectiveId   INTEGER REFERENCES AnnualObjectives(Id),
  Name                TEXT NOT NULL,
  Description         TEXT,
  OwnerUserId         INTEGER REFERENCES Users(Id),
  StrategicObjectiveId INTEGER REFERENCES StrategicObjectives(Id),
  StrategicKpiId      INTEGER REFERENCES StrategicKPIs(Id),
  StartDate           TEXT,
  EndDate             TEXT,
  ExpectedOutcome     TEXT,
  Kpi                 TEXT,
  Target              TEXT,
  BudgetEstimate      REAL,
  Priority            TEXT NOT NULL DEFAULT 'MEDIUM',
  Dependency          TEXT,
  Risk                TEXT,
  SupportRequired     TEXT,
  Status              TEXT NOT NULL DEFAULT 'DRAFT',
  DiscussInOffsite    INTEGER NOT NULL DEFAULT 0,
  IsDeleted           INTEGER NOT NULL DEFAULT 0,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

-- ---------- Challenges ---------------------------------------------
CREATE TABLE IF NOT EXISTS Challenges (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorPlanId        INTEGER REFERENCES SectorPlans(Id),
  SectorId            INTEGER NOT NULL REFERENCES Sectors(Id),
  Title               TEXT NOT NULL,
  Description         TEXT,
  AnnualObjectiveId   INTEGER REFERENCES AnnualObjectives(Id),
  InitiativeId        INTEGER REFERENCES Initiatives(Id),
  StrategicObjectiveId INTEGER REFERENCES StrategicObjectives(Id),
  Impact              TEXT,
  RootCause           TEXT,
  ProposedSolution    TEXT,
  SupportRequired     TEXT,
  RequiresExecutiveDecision INTEGER NOT NULL DEFAULT 0,
  DiscussInOffsite    INTEGER NOT NULL DEFAULT 0,
  Status              TEXT NOT NULL DEFAULT 'OPEN',
  IsDeleted           INTEGER NOT NULL DEFAULT 0,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

-- Many-to-many: a challenge can span several sectors (section 10)
CREATE TABLE IF NOT EXISTS ChallengeSectors (
  ChallengeId   INTEGER NOT NULL REFERENCES Challenges(Id),
  SectorId      INTEGER NOT NULL REFERENCES Sectors(Id),
  PRIMARY KEY (ChallengeId, SectorId)
);

-- ---------- Dependencies -------------------------------------------
CREATE TABLE IF NOT EXISTS Dependencies (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  PlanningCycleId     INTEGER NOT NULL REFERENCES PlanningCycles(Id),
  RequestingSectorId  INTEGER NOT NULL REFERENCES Sectors(Id),
  SupportingSectorId  INTEGER NOT NULL REFERENCES Sectors(Id),
  InitiativeId        INTEGER REFERENCES Initiatives(Id),
  Description         TEXT NOT NULL,
  RequiredByDate      TEXT,
  Status              TEXT NOT NULL DEFAULT 'PENDING',
  Comment             TEXT,
  IsDeleted           INTEGER NOT NULL DEFAULT 0,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

-- ---------- Review workflow ----------------------------------------
CREATE TABLE IF NOT EXISTS ReviewRounds (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  SectorPlanId        INTEGER NOT NULL REFERENCES SectorPlans(Id),
  RoundNumber         INTEGER NOT NULL,
  Status              TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN, CLOSED
  OpenedAt            TEXT NOT NULL DEFAULT (datetime('now')),
  ClosedAt            TEXT,
  UNIQUE(SectorPlanId, RoundNumber)
);

-- A review comment is always attached to a specific planning item
CREATE TABLE IF NOT EXISTS ReviewComments (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  ReviewRoundId       INTEGER NOT NULL REFERENCES ReviewRounds(Id),
  SectorPlanId        INTEGER NOT NULL REFERENCES SectorPlans(Id),
  EntityType          TEXT NOT NULL,   -- 'AnnualObjective','Initiative','Challenge','Dependency'
  EntityId            INTEGER NOT NULL,
  FieldRef            TEXT,            -- optional field the comment is about (e.g. 'Target')
  Body                TEXT NOT NULL,
  Status              TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, RESPONDED, RESOLVED, DISPUTED, ESCALATED
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  IsDeleted           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS CommentResponses (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  ReviewCommentId     INTEGER NOT NULL REFERENCES ReviewComments(Id),
  Body                TEXT NOT NULL,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id)
);

-- ---------- Escalation & executive decisions -----------------------
CREATE TABLE IF NOT EXISTS DecisionCases (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  PlanningCycleId     INTEGER NOT NULL REFERENCES PlanningCycles(Id),
  SectorId            INTEGER NOT NULL REFERENCES Sectors(Id),
  ReviewCommentId     INTEGER REFERENCES ReviewComments(Id),
  EntityType          TEXT,
  EntityId            INTEGER,
  Topic               TEXT NOT NULL,
  SectorPosition      TEXT,
  PlanningPosition    TEXT,
  SectorJustification TEXT,
  PlanningJustification TEXT,
  Impact              TEXT,
  Recommendation      TEXT,
  Status              TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, ESCALATED, DECIDED
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  UpdatedBy           INTEGER REFERENCES Users(Id),
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS ExecutiveDecisions (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  DecisionCaseId      INTEGER NOT NULL REFERENCES DecisionCases(Id),
  Decision            TEXT NOT NULL,  -- APPROVE_SECTOR, APPROVE_PLANNING, REQUEST_MODIFICATION, OTHER
  Comment             TEXT,
  DecidedBy           INTEGER REFERENCES Users(Id),
  DecidedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Offsite ------------------------------------------------
CREATE TABLE IF NOT EXISTS OffsiteTopics (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  PlanningCycleId     INTEGER NOT NULL REFERENCES PlanningCycles(Id),
  Topic               TEXT NOT NULL,
  Background          TEXT,
  StrategicObjectiveId INTEGER REFERENCES StrategicObjectives(Id),
  SectorId            INTEGER REFERENCES Sectors(Id),
  InitiativeId        INTEGER REFERENCES Initiatives(Id),
  ChallengeId         INTEGER REFERENCES Challenges(Id),
  Issue               TEXT,
  Options             TEXT,
  Recommendation      TEXT,
  DiscussionNotes     TEXT,
  FinalDecision       TEXT,
  ActionOwnerUserId   INTEGER REFERENCES Users(Id),
  DueDate             TEXT,
  Source              TEXT,           -- 'MANUAL','INITIATIVE','CHALLENGE','DECISION'
  Status              TEXT NOT NULL DEFAULT 'PROPOSED', -- PROPOSED, DISCUSSED, DECIDED
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CreatedBy           INTEGER REFERENCES Users(Id),
  UpdatedAt           TEXT,
  RowVersion          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS Actions (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  OffsiteTopicId      INTEGER REFERENCES OffsiteTopics(Id),
  Title               TEXT NOT NULL,
  OwnerUserId         INTEGER REFERENCES Users(Id),
  DueDate             TEXT,
  Status              TEXT NOT NULL DEFAULT 'OPEN',
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Tasks / Notifications / Email --------------------------
CREATE TABLE IF NOT EXISTS Tasks (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  UserId              INTEGER NOT NULL REFERENCES Users(Id),
  Type                TEXT NOT NULL,   -- REVIEW, RESPOND_COMMENT, APPROVE_PLAN, EXEC_DECISION, MODIFY
  Title               TEXT NOT NULL,
  EntityType          TEXT,
  EntityId            INTEGER,
  Priority            TEXT NOT NULL DEFAULT 'MEDIUM',
  DueDate             TEXT,
  Status              TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, DONE
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  CompletedAt         TEXT
);

CREATE TABLE IF NOT EXISTS Notifications (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  UserId              INTEGER NOT NULL REFERENCES Users(Id),
  Type                TEXT NOT NULL,
  Title               TEXT NOT NULL,
  Body                TEXT,
  EntityType          TEXT,
  EntityId            INTEGER,
  Link                TEXT,
  IsRead              INTEGER NOT NULL DEFAULT 0,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS NotificationRules (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  EventKey            TEXT NOT NULL,   -- e.g. 'DEADLINE', 'COMMENT_PENDING'
  OffsetDays          INTEGER,         -- for deadline-based reminders
  ChannelEmail        INTEGER NOT NULL DEFAULT 1,
  ChannelInApp        INTEGER NOT NULL DEFAULT 1,
  IsActive            INTEGER NOT NULL DEFAULT 1,
  Description         TEXT
);

CREATE TABLE IF NOT EXISTS EmailQueue (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  ToAddress           TEXT NOT NULL,
  ToName              TEXT,
  Subject             TEXT NOT NULL,
  Body                TEXT NOT NULL,
  Status              TEXT NOT NULL DEFAULT 'PENDING', -- PENDING, PROCESSING, SENT, FAILED
  RetryCount          INTEGER NOT NULL DEFAULT 0,
  LastAttemptAt       TEXT,
  ErrorMessage        TEXT,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  SentAt              TEXT
);

-- ---------- Attachments --------------------------------------------
CREATE TABLE IF NOT EXISTS Attachments (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  EntityType          TEXT NOT NULL,
  EntityId            INTEGER NOT NULL,
  FileName            TEXT NOT NULL,
  StoredPath          TEXT NOT NULL,
  ContentType         TEXT,
  SizeBytes           INTEGER,
  UploadedBy          INTEGER REFERENCES Users(Id),
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now')),
  IsDeleted           INTEGER NOT NULL DEFAULT 0
);

-- ---------- Audit & versioning -------------------------------------
CREATE TABLE IF NOT EXISTS AuditLogs (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  UserId              INTEGER REFERENCES Users(Id),
  Action              TEXT NOT NULL,   -- LOGIN, CREATE, EDIT, DELETE, SUBMIT, APPROVE...
  EntityType          TEXT,
  EntityId            INTEGER,
  OldValue            TEXT,
  NewValue            TEXT,
  Ip                  TEXT,
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS EntityVersions (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  EntityType          TEXT NOT NULL,
  EntityId            INTEGER NOT NULL,
  FieldName           TEXT NOT NULL,
  OldValue            TEXT,
  NewValue            TEXT,
  Reason              TEXT,
  ChangedBy           INTEGER REFERENCES Users(Id),
  ChangedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ActivityTimeline (
  Id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  EntityType          TEXT NOT NULL,
  EntityId            INTEGER NOT NULL,
  Event               TEXT NOT NULL,
  Detail              TEXT,
  UserId              INTEGER REFERENCES Users(Id),
  CreatedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Indexes ------------------------------------------------
CREATE INDEX IF NOT EXISTS IX_SectorPlans_Cycle ON SectorPlans(PlanningCycleId);
CREATE INDEX IF NOT EXISTS IX_AnnualObjectives_Plan ON AnnualObjectives(SectorPlanId);
CREATE INDEX IF NOT EXISTS IX_Initiatives_Plan ON Initiatives(SectorPlanId);
CREATE INDEX IF NOT EXISTS IX_Challenges_Sector ON Challenges(SectorId);
CREATE INDEX IF NOT EXISTS IX_ReviewComments_Entity ON ReviewComments(EntityType, EntityId);
CREATE INDEX IF NOT EXISTS IX_ReviewComments_Plan ON ReviewComments(SectorPlanId);
CREATE INDEX IF NOT EXISTS IX_Tasks_User ON Tasks(UserId, Status);
CREATE INDEX IF NOT EXISTS IX_Notifications_User ON Notifications(UserId, IsRead);
CREATE INDEX IF NOT EXISTS IX_EmailQueue_Status ON EmailQueue(Status);
CREATE INDEX IF NOT EXISTS IX_Audit_Entity ON AuditLogs(EntityType, EntityId);
CREATE INDEX IF NOT EXISTS IX_Timeline_Entity ON ActivityTimeline(EntityType, EntityId);
