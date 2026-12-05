-- Workspace-scoped service catalog and explicit dependency graph.
CREATE TABLE workspace_monitor_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
  slug text NOT NULL CHECK (length(slug) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '',
  tier text NOT NULL DEFAULT 'standard' CHECK (tier IN ('critical','high','standard','low')),
  owner_user_id text REFERENCES "user"(id) ON DELETE SET NULL,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_monitor_services_workspace_id_unique UNIQUE (workspace_id,id),
  CONSTRAINT workspace_monitor_services_slug_unique UNIQUE (workspace_id,slug)
);
CREATE INDEX workspace_monitor_services_workspace_tier_idx
  ON workspace_monitor_services(workspace_id,tier,name);

CREATE TABLE workspace_monitor_service_monitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  service_id uuid NOT NULL,
  automation_id uuid NOT NULL,
  relationship text NOT NULL DEFAULT 'primary' CHECK (relationship IN ('primary','supporting')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_monitor_service_monitors_pair_unique UNIQUE (workspace_id,service_id,automation_id),
  CONSTRAINT workspace_monitor_service_monitors_service_fk FOREIGN KEY (workspace_id,service_id)
    REFERENCES workspace_monitor_services(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT workspace_monitor_service_monitors_automation_fk FOREIGN KEY (workspace_id,automation_id)
    REFERENCES workspace_automations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_service_monitors_automation_idx
  ON workspace_monitor_service_monitors(workspace_id,automation_id);

CREATE TABLE workspace_monitor_service_dependencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  service_id uuid NOT NULL,
  depends_on_service_id uuid NOT NULL,
  relationship text NOT NULL DEFAULT 'depends_on' CHECK (relationship IN ('depends_on','calls','hosted_on','data_from')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_monitor_service_dependencies_pair_unique UNIQUE (workspace_id,service_id,depends_on_service_id),
  CONSTRAINT workspace_monitor_service_dependencies_not_self CHECK (service_id <> depends_on_service_id),
  CONSTRAINT workspace_monitor_service_dependencies_service_fk FOREIGN KEY (workspace_id,service_id)
    REFERENCES workspace_monitor_services(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT workspace_monitor_service_dependencies_target_fk FOREIGN KEY (workspace_id,depends_on_service_id)
    REFERENCES workspace_monitor_services(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_service_dependencies_target_idx
  ON workspace_monitor_service_dependencies(workspace_id,depends_on_service_id);
