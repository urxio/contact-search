import type { PoolClient } from "pg"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pool } from "@/lib/db-pool"
import { normalizeDictionaryNames } from "@/lib/dictionary"

const CENTRAL_SLUG = "central-french-alexandria"
const CENTRAL_NAME = "Central French Alexandria"
const CENTRAL_SEARCH_ZIPCODES = `20101 20102 20103 20104 20105 20108 20109 20110 20111 20112 20113 20117 20118 20119 20120 20121 20122 20124 20129 20131 20132 20134 20135 20136 20137 20141 20142 20143 20146 20147 20148 20151 20152 20153 20155 20156 20158 20159 20160 20163 20164 20165 20166 20167 20168 20169 20170 20171 20172 20175 20176 20177 20178 20180 20181 20182 20187 20190 20191 20192 20193 20194 20195 20196 20197 22003 22009 22015 22025 22026 22027 22030 22031 22032 22033 22034 22035 22036 22037 22038 22039 22040 22041 22042 22043 22044 22045 22046 22047 22060 22066 22067 22079 22081 22082 22092 22093 22095 22101 22102 22103 22106 22107 22108 22109 22110 22111 22112 22113 22114 22115 22116 22117 22118 22119 22120 22121 22122 22124 22125 22134 22135 22150 22151 22152 22153 22154 22155 22156 22157 22158 22159 22160 22161 22172 22180 22181 22182 22183 22184 22185 22191 22192 22193 22194 22195 22199 22201 22202 22203 22204 22205 22206 22207 22208 22209 22210 22211 22212 22213 22214 22215 22216 22217 22218 22219 22222 22223 22225 22226 22227 22229 22230 22234 22240 22241 22242 22243 22244 22245 22246 22301 22302 22303 22304 22305 22306 22307 22308 22309 22310 22311 22312 22313 22314 22315 22320 22321 22331 22332 22333 22334 22336 22401 22402 22403 22404 22405 22406 22407 22412 22430 22463 22471 22554 22555 22556 22712`.split(" ")

type Migration = { version: number; name: string; run(client: PoolClient): Promise<void> }

async function bootstrapLegacyTables(client: PoolClient) {
  await client.query(`CREATE TABLE IF NOT EXISTS submissions (id SERIAL PRIMARY KEY,user_id TEXT NOT NULL,submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),contact_count INT NOT NULL DEFAULT 0,potentially_french INT NOT NULL DEFAULT 0,not_french INT NOT NULL DEFAULT 0,duplicate INT NOT NULL DEFAULT 0,not_checked INT NOT NULL DEFAULT 0,global_notes TEXT,territory_zipcode TEXT,territory_page_range TEXT,contacts JSONB NOT NULL,review_status TEXT NOT NULL DEFAULT 'pending',archived BOOLEAN NOT NULL DEFAULT FALSE)`)
  await client.query(`CREATE TABLE IF NOT EXISTS otm_files (id INT PRIMARY KEY,filename TEXT NOT NULL,filedata BYTEA NOT NULL,uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
  await client.query(`CREATE TABLE IF NOT EXISTS dismissed_name_feedback (id SERIAL PRIMARY KEY,name TEXT NOT NULL,list TEXT NOT NULL CHECK(list IN ('add','remove')),dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(name,list))`)
  await client.query(`CREATE TABLE IF NOT EXISTS dismissed_dictionary_scan_matches (id SERIAL PRIMARY KEY,submission_id INT NOT NULL,contact_id TEXT NOT NULL,dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(submission_id,contact_id))`)
  await client.query(`CREATE TABLE IF NOT EXISTS zt_zipcodes (id SERIAL PRIMARY KEY,city TEXT NOT NULL,zipcode TEXT NOT NULL UNIQUE,total_pages INT NOT NULL DEFAULT 0,territory TEXT NOT NULL DEFAULT 'Lacy Boulevard',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
  await client.query(`CREATE TABLE IF NOT EXISTS zt_users (id SERIAL PRIMARY KEY,name TEXT NOT NULL UNIQUE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
  await client.query(`CREATE TABLE IF NOT EXISTS zt_segments (id SERIAL PRIMARY KEY,zipcode_id INT NOT NULL REFERENCES zt_zipcodes(id) ON DELETE CASCADE,page_start INT NOT NULL,page_end INT,owner TEXT NOT NULL DEFAULT '',stopped_at_page INT,status TEXT NOT NULL DEFAULT 'Not started',notes TEXT NOT NULL DEFAULT '',updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
  await client.query(`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'pending'`)
  await client.query(`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE`)
  await client.query(`ALTER TABLE zt_zipcodes ADD COLUMN IF NOT EXISTS territory TEXT NOT NULL DEFAULT 'Lacy Boulevard'`)
}

const migrations: Migration[] = [{
  version: 1,
  name: "multi tenant foundation",
  async run(client) {
    await client.query(`CREATE TABLE congregations (id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),settings JSONB NOT NULL DEFAULT '{}'::jsonb,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    await client.query(`CREATE TABLE users (id BIGSERIAL PRIMARY KEY,email TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,password_hash TEXT NOT NULL,is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,failed_login_count INT NOT NULL DEFAULT 0,locked_until TIMESTAMPTZ,password_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),CHECK(email=lower(trim(email))))`)
    await client.query(`CREATE TABLE congregation_memberships (id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('member','admin')),status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),display_name TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(user_id,congregation_id))`)
    await client.query(`CREATE TABLE auth_sessions (id TEXT PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TIMESTAMPTZ NOT NULL,last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),revoked_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    await client.query(`CREATE TABLE legacy_identities (id BIGSERIAL PRIMARY KEY,congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,normalized_name TEXT NOT NULL,display_name TEXT NOT NULL,linked_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(congregation_id,normalized_name))`)
    await client.query(`CREATE TABLE invitations (id BIGSERIAL PRIMARY KEY,congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,email TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('member','admin')),token_hash TEXT NOT NULL UNIQUE,legacy_identity_id BIGINT REFERENCES legacy_identities(id) ON DELETE SET NULL,expires_at TIMESTAMPTZ NOT NULL,accepted_at TIMESTAMPTZ,created_by_user_id BIGINT NOT NULL REFERENCES users(id),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    await client.query(`CREATE TABLE password_reset_tokens (id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,token_hash TEXT NOT NULL UNIQUE,expires_at TIMESTAMPTZ NOT NULL,used_at TIMESTAMPTZ,created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    await client.query(`CREATE TABLE contact_drafts (id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,contacts JSONB NOT NULL DEFAULT '[]'::jsonb,global_notes TEXT NOT NULL DEFAULT '',territory_zipcode TEXT NOT NULL DEFAULT '',territory_page_range TEXT NOT NULL DEFAULT '',last_verified_contact_id TEXT,revision INT NOT NULL DEFAULT 1 CHECK(revision>0),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(user_id,congregation_id))`)
    await client.query(`CREATE TABLE audit_events (id BIGSERIAL PRIMARY KEY,actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,congregation_id BIGINT REFERENCES congregations(id) ON DELETE SET NULL,action TEXT NOT NULL,target_type TEXT,target_id TEXT,metadata JSONB NOT NULL DEFAULT '{}'::jsonb,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)

    await client.query(`INSERT INTO congregations(name,slug,settings) VALUES($1,$2,$3::jsonb) ON CONFLICT(slug) DO NOTHING`,[CENTRAL_NAME,CENTRAL_SLUG,JSON.stringify({searchTerritoryZipcodes:CENTRAL_SEARCH_ZIPCODES})])
    const result=await client.query<{id:string}>(`SELECT id FROM congregations WHERE slug=$1`,[CENTRAL_SLUG]); const congregationId=result.rows[0].id
    for (const table of ["submissions","otm_files","dismissed_name_feedback","dismissed_dictionary_scan_matches","zt_zipcodes","zt_users","zt_segments"]) {
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS congregation_id BIGINT REFERENCES congregations(id) ON DELETE CASCADE`)
      await client.query(`UPDATE ${table} SET congregation_id=$1 WHERE congregation_id IS NULL`,[congregationId])
      await client.query(`ALTER TABLE ${table} ALTER COLUMN congregation_id SET NOT NULL`)
    }
    await client.query(`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`)
    await client.query(`ALTER TABLE zt_segments ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`)
    await client.query(`CREATE SEQUENCE IF NOT EXISTS otm_files_id_seq OWNED BY otm_files.id`)
    await client.query(`SELECT setval('otm_files_id_seq',COALESCE((SELECT max(id) FROM otm_files),0)+1,false)`)
    await client.query(`ALTER TABLE otm_files ALTER COLUMN id SET DEFAULT nextval('otm_files_id_seq')`)
    await client.query(`ALTER TABLE otm_files ADD CONSTRAINT otm_files_congregation_unique UNIQUE(congregation_id)`)
    await client.query(`ALTER TABLE zt_zipcodes DROP CONSTRAINT IF EXISTS zt_zipcodes_zipcode_key`)
    await client.query(`ALTER TABLE zt_zipcodes ADD CONSTRAINT zt_zipcodes_congregation_zipcode_unique UNIQUE(congregation_id,zipcode)`)
    await client.query(`ALTER TABLE zt_users DROP CONSTRAINT IF EXISTS zt_users_name_key`)
    await client.query(`ALTER TABLE zt_users ADD CONSTRAINT zt_users_congregation_name_unique UNIQUE(congregation_id,name)`)
    await client.query(`ALTER TABLE dismissed_name_feedback DROP CONSTRAINT IF EXISTS dismissed_name_feedback_name_list_key`)
    await client.query(`ALTER TABLE dismissed_name_feedback ADD CONSTRAINT dismissed_feedback_congregation_name_list_unique UNIQUE(congregation_id,name,list)`)
    await client.query(`ALTER TABLE dismissed_dictionary_scan_matches DROP CONSTRAINT IF EXISTS dismissed_dictionary_scan_matches_submission_id_contact_id_key`)
    await client.query(`ALTER TABLE dismissed_dictionary_scan_matches ADD CONSTRAINT dismissed_scan_congregation_submission_contact_unique UNIQUE(congregation_id,submission_id,contact_id)`)
    await client.query(`DELETE FROM dismissed_dictionary_scan_matches d WHERE NOT EXISTS (SELECT 1 FROM submissions s WHERE s.id=d.submission_id AND s.congregation_id=d.congregation_id)`)
    await client.query(`ALTER TABLE dismissed_dictionary_scan_matches ADD CONSTRAINT dismissed_scan_submission_fk FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE`)
    await client.query(`INSERT INTO legacy_identities(congregation_id,normalized_name,display_name) SELECT $1,lower(trim(name)),min(trim(name)) FROM (SELECT user_id name FROM submissions UNION ALL SELECT owner name FROM zt_segments WHERE trim(owner)<>'' UNION ALL SELECT name FROM zt_users) n WHERE trim(name)<>'' GROUP BY lower(trim(name)) ON CONFLICT DO NOTHING`,[congregationId])
    await client.query(`CREATE INDEX submissions_tenant_date_idx ON submissions(congregation_id,submitted_at DESC)`)
    await client.query(`CREATE INDEX zt_segments_tenant_zip_idx ON zt_segments(congregation_id,zipcode_id)`)
    await client.query(`CREATE INDEX memberships_tenant_status_idx ON congregation_memberships(congregation_id,status)`)
    await client.query(`CREATE INDEX audit_events_tenant_date_idx ON audit_events(congregation_id,created_at DESC)`)
    await client.query(`CREATE INDEX auth_sessions_user_expiry_idx ON auth_sessions(user_id,expires_at)`)
  },
},{
  version:2,name:"tenant data checks",async run(client){
    await client.query(`ALTER TABLE zt_zipcodes ADD CONSTRAINT zt_zipcodes_total_pages_check CHECK(total_pages>=0) NOT VALID`)
    await client.query(`ALTER TABLE zt_segments ADD CONSTRAINT zt_segments_page_range_check CHECK(page_start>0 AND (page_end IS NULL OR page_end>=page_start) AND (stopped_at_page IS NULL OR stopped_at_page>=page_start)) NOT VALID`)
    await client.query(`ALTER TABLE zt_segments ADD CONSTRAINT zt_segments_status_check CHECK(status IN ('Not started','In progress','Completed')) NOT VALID`)
  }
},{
  version:3,name:"composite tenant integrity",async run(client){
    await client.query(`ALTER TABLE submissions ADD CONSTRAINT submissions_id_congregation_unique UNIQUE(id,congregation_id)`)
    await client.query(`ALTER TABLE zt_zipcodes ADD CONSTRAINT zt_zipcodes_id_congregation_unique UNIQUE(id,congregation_id)`)
    await client.query(`ALTER TABLE zt_segments ADD CONSTRAINT zt_segments_zipcode_tenant_fk FOREIGN KEY(zipcode_id,congregation_id) REFERENCES zt_zipcodes(id,congregation_id) ON DELETE CASCADE`)
    await client.query(`ALTER TABLE dismissed_dictionary_scan_matches DROP CONSTRAINT dismissed_scan_submission_fk`)
    await client.query(`ALTER TABLE dismissed_dictionary_scan_matches ADD CONSTRAINT dismissed_scan_submission_tenant_fk FOREIGN KEY(submission_id,congregation_id) REFERENCES submissions(id,congregation_id) ON DELETE CASCADE`)
  }
},{
  version:4,name:"normalized tenant identities",async run(client){
    await client.query(`DELETE FROM zt_users duplicate USING zt_users keeper WHERE duplicate.congregation_id=keeper.congregation_id AND lower(trim(duplicate.name))=lower(trim(keeper.name)) AND duplicate.id>keeper.id`)
    await client.query(`CREATE UNIQUE INDEX zt_users_tenant_normalized_name_unique ON zt_users(congregation_id,lower(trim(name)))`)
    await client.query(`CREATE INDEX submissions_tenant_user_date_idx ON submissions(congregation_id,user_id,submitted_at DESC)`)
    await client.query(`ALTER TABLE submissions ADD CONSTRAINT submissions_nonnegative_counts_check CHECK(contact_count>=0 AND potentially_french>=0 AND not_french>=0 AND duplicate>=0 AND not_checked>=0) NOT VALID`)
    await client.query(`ALTER TABLE submissions ADD CONSTRAINT submissions_review_status_check CHECK(review_status IN ('pending','in_review','reviewed')) NOT VALID`)
  }
},{
  version:5,name:"member preferences",async run(client){
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{}'::jsonb`)
  }
},{
  version:6,name:"contact package library",async run(client){
    await client.query(`ALTER TABLE zt_segments ADD CONSTRAINT zt_segments_id_congregation_unique UNIQUE(id,congregation_id)`)
    await client.query(`CREATE TABLE contact_packages (
      id BIGSERIAL PRIMARY KEY,
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      segment_id INT NOT NULL,
      uploaded_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
      visibility TEXT NOT NULL CHECK(visibility IN ('shared','private')),
      original_filename TEXT NOT NULL DEFAULT '',
      contacts JSONB NOT NULL CHECK(jsonb_typeof(contacts)='array'),
      contact_count INT NOT NULL CHECK(contact_count>0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(segment_id),
      CONSTRAINT contact_packages_segment_tenant_fk FOREIGN KEY(segment_id,congregation_id)
        REFERENCES zt_segments(id,congregation_id) ON DELETE RESTRICT
    )`)
    await client.query(`CREATE INDEX contact_packages_tenant_date_idx ON contact_packages(congregation_id,created_at DESC)`)
    await client.query(`CREATE INDEX contact_packages_uploader_idx ON contact_packages(congregation_id,uploaded_by_user_id)`)
  }
},{
  version:7,name:"personal search activity",async run(client){
    await client.query(`CREATE TABLE search_activity_buckets (
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bucket_started_at TIMESTAMPTZ NOT NULL,
      active_seconds SMALLINT NOT NULL CHECK(active_seconds BETWEEN 1 AND 30),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(congregation_id,user_id,bucket_started_at)
    )`)
    await client.query(`CREATE INDEX search_activity_user_date_idx ON search_activity_buckets(congregation_id,user_id,bucket_started_at DESC)`)
    await client.query(`CREATE INDEX search_activity_team_date_idx ON search_activity_buckets(congregation_id,bucket_started_at DESC)`)
  }
},{
  version:8,name:"platform surname dictionary",async run(client){
    await client.query(`CREATE TABLE surname_dictionary (
      name TEXT PRIMARY KEY CHECK(name=lower(trim(name)) AND length(name) BETWEEN 1 AND 120),
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    const source = await readFile(join(process.cwd(), "public", "name-dictionary-cleaned-suggestion.txt"), "utf8")
    const names = normalizeDictionaryNames(source.split(/\r?\n/))
    if (names.length > 0) {
      await client.query(
        `INSERT INTO surname_dictionary(name)
         SELECT candidate FROM unnest($1::text[]) candidate
         ON CONFLICT(name) DO NOTHING`,
        [names],
      )
    }
  }
},{
  version:9,name:"invitation revocation history",async run(client){
    await client.query(`ALTER TABLE invitations ADD COLUMN revoked_at TIMESTAMPTZ`)
    await client.query(`CREATE INDEX invitations_tenant_date_idx ON invitations(congregation_id,created_at DESC)`)
  }
},{
  version:10,name:"Excel handoff progress",async run(client){
    await client.query(`ALTER TABLE contact_packages
      ADD COLUMN saved_progress JSONB,
      ADD COLUMN assignment_revision INT NOT NULL DEFAULT 0,
      ADD CONSTRAINT contact_packages_id_tenant_unique UNIQUE(id,congregation_id)`)
    await client.query(`ALTER TABLE contact_drafts
      ADD COLUMN package_id BIGINT,
      ADD COLUMN package_assignment_revision INT,
      ADD CONSTRAINT contact_drafts_package_tenant_fk FOREIGN KEY(package_id,congregation_id)
        REFERENCES contact_packages(id,congregation_id) ON DELETE SET NULL (package_id)`)
    await client.query(`CREATE INDEX contact_drafts_package_idx ON contact_drafts(package_id) WHERE package_id IS NOT NULL`)
    // Recover only the current assignee's draft for this exact territory range.
    await client.query(`UPDATE contact_drafts d SET package_id=cp.id,package_assignment_revision=cp.assignment_revision
      FROM contact_packages cp JOIN zt_segments s ON s.id=cp.segment_id AND s.congregation_id=cp.congregation_id
      JOIN zt_zipcodes z ON z.id=s.zipcode_id AND z.congregation_id=s.congregation_id
      WHERE d.congregation_id=cp.congregation_id AND d.user_id=s.owner_user_id
        AND s.status <> 'Completed' AND trim(d.territory_zipcode)=z.zipcode
        AND trim(d.territory_page_range)=s.page_start::text || '-' || s.page_end::text`)
    await client.query(`UPDATE contact_packages cp SET saved_progress=jsonb_build_object(
      'contacts',d.contacts,'globalNotes',d.global_notes,'lastVerifiedId',d.last_verified_contact_id)
      FROM contact_drafts d WHERE d.package_id=cp.id AND d.congregation_id=cp.congregation_id`)
  }
},{
  version:11,name:"congregation custom instructions",async run(client){
    await client.query(`CREATE TABLE congregation_instructions (
      id BIGSERIAL PRIMARY KEY,
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
      body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 5000),
      position INT NOT NULL CHECK(position >= 0),
      revision INT NOT NULL DEFAULT 1 CHECK(revision > 0),
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(congregation_id, position)
    )`)
    await client.query(`CREATE INDEX congregation_instructions_tenant_position_idx ON congregation_instructions(congregation_id,position,id)`)
  }
},{
  version:12,name:"instruction image uploads",async run(client){
    await client.query(`ALTER TABLE congregation_instructions DROP CONSTRAINT IF EXISTS congregation_instructions_body_check`)
    await client.query(`ALTER TABLE congregation_instructions ADD CONSTRAINT congregation_instructions_body_check CHECK(length(trim(body)) BETWEEN 1 AND 750000)`)
  }
},{
  version:13,name:"instruction view acknowledgements",async run(client){
    await client.query(`CREATE TABLE congregation_instruction_views (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      instruction_id BIGINT NOT NULL REFERENCES congregation_instructions(id) ON DELETE CASCADE,
      instruction_revision INT NOT NULL CHECK(instruction_revision > 0),
      viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id,instruction_id,instruction_revision)
    )`)
    await client.query(`CREATE INDEX congregation_instruction_views_notification_idx ON congregation_instruction_views(congregation_id,user_id,instruction_id,instruction_revision)`)
  }
},{
  version:14,name:"newest congregation instructions first",async run(client){
    await client.query(`UPDATE congregation_instructions SET position=position+1000000`)
    await client.query(`WITH ordered AS (
      SELECT id,row_number() OVER (PARTITION BY congregation_id ORDER BY created_at DESC,id DESC)::int-1 position
      FROM congregation_instructions
    ) UPDATE congregation_instructions ci SET position=ordered.position FROM ordered WHERE ci.id=ordered.id`)
  }
},{
  version:15,name:"shared surname country cache",async run(client){
    await client.query(`CREATE TABLE surname_country_cache (
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      surname TEXT NOT NULL CHECK(length(surname) BETWEEN 1 AND 120),
      countries TEXT[] NOT NULL CHECK(cardinality(countries) BETWEEN 0 AND 3),
      source TEXT NOT NULL CHECK(source IN ('onograph','manual')),
      updated_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(congregation_id,surname)
    )`)
    await client.query(`CREATE INDEX surname_country_cache_updated_idx ON surname_country_cache(congregation_id,updated_at DESC)`)
  }
},{
  version:16,name:"shared surname origin research cache",async run(client){
    await client.query(`CREATE TABLE surname_origin_cache (
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      surname TEXT NOT NULL CHECK(length(surname) BETWEEN 1 AND 120),
      origins JSONB NOT NULL CHECK(jsonb_typeof(origins)='array'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(congregation_id,surname)
    )`)
  }
},{
  version:17,name:"single active draft editor",async run(client){
    await client.query(`CREATE TABLE contact_draft_edit_sessions (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      session_id UUID NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id,congregation_id)
    )`)
  }
},{
  version:18,name:"platform surname origin research cache",async run(client){
    await client.query(`CREATE TABLE platform_surname_origin_cache (
      surname TEXT PRIMARY KEY CHECK(length(surname) BETWEEN 1 AND 120),
      origins JSONB NOT NULL CHECK(jsonb_typeof(origins)='array'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    await client.query(`INSERT INTO platform_surname_origin_cache(surname,origins,created_at,updated_at)
      SELECT DISTINCT ON (surname) surname,origins,created_at,updated_at
      FROM surname_origin_cache
      ORDER BY surname,updated_at DESC,congregation_id DESC`)
  }
},{
  version:19,name:"unclear surname origin review contacts",async run(client){
    await client.query(`ALTER TABLE platform_surname_origin_cache
      ADD COLUMN reviewed_at TIMESTAMPTZ,
      ADD COLUMN reviewed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`)
    await client.query(`CREATE TABLE platform_surname_origin_review_contacts (
      surname TEXT NOT NULL REFERENCES platform_surname_origin_cache(surname) ON DELETE CASCADE,
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(surname,congregation_id,contact_id)
    )`)
  }
},{
  version:20,name:"admin-only congregation instructions",async run(client){
    await client.query(`ALTER TABLE congregation_instructions
      ADD COLUMN audience TEXT NOT NULL DEFAULT 'everyone' CHECK(audience IN ('everyone','admins'))`)
  }
},{
  version:21,name:"platform instructions for congregation admins",async run(client){
    // Admin guidance moved to a single platform-written list; congregation
    // instructions are for everyone again.
    await client.query(`ALTER TABLE congregation_instructions DROP COLUMN IF EXISTS audience`)
    await client.query(`CREATE TABLE platform_admin_instructions (
      id BIGSERIAL PRIMARY KEY,
      title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
      body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 750000),
      position INT NOT NULL UNIQUE CHECK(position >= 0),
      revision INT NOT NULL DEFAULT 1 CHECK(revision > 0),
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
  }
},{
  version:22,name:"admin instruction view acknowledgements",async run(client){
    await client.query(`CREATE TABLE platform_admin_instruction_views (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      instruction_id BIGINT NOT NULL REFERENCES platform_admin_instructions(id) ON DELETE CASCADE,
      instruction_revision INT NOT NULL CHECK(instruction_revision > 0),
      viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id,instruction_id,instruction_revision)
    )`)
  }
},{
  version:23,name:"current segment owner names",async run(client){
    // Owner names were copied as text when a segment was taken; bring renamed members up to date.
    await client.query(`UPDATE zt_segments s
      SET owner=COALESCE((SELECT NULLIF(TRIM(m.display_name),'') FROM congregation_memberships m
        WHERE m.user_id=s.owner_user_id AND m.congregation_id=s.congregation_id),u.display_name)
      FROM users u
      WHERE s.owner_user_id=u.id`)
  }
},{
  version:24,name:"potentially French export batches",async run(client){
    // Each CSV export of Potentially French contacts becomes a batch. Items keep a
    // snapshot of the exported row so a batch can be re-downloaded unchanged, and
    // the (submission_id, contact_id) key keeps a contact in at most one batch.
    await client.query(`CREATE TABLE french_contact_exports (
      id BIGSERIAL PRIMARY KEY,
      congregation_id BIGINT REFERENCES congregations(id) ON DELETE CASCADE,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      state_value TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      archived_at TIMESTAMPTZ
    )`)
    await client.query(`CREATE INDEX french_contact_exports_congregation_idx ON french_contact_exports(congregation_id, created_at DESC)`)
    await client.query(`CREATE TABLE french_contact_export_items (
      export_id BIGINT NOT NULL REFERENCES french_contact_exports(id) ON DELETE CASCADE,
      submission_id INT NOT NULL,
      contact_id TEXT NOT NULL,
      contact JSONB NOT NULL,
      PRIMARY KEY(submission_id, contact_id)
    )`)
    await client.query(`CREATE INDEX french_contact_export_items_export_idx ON french_contact_export_items(export_id)`)
  }

},{
  version:25,name:"admin automated surname screening",async run(client){
    await client.query(`CREATE TABLE screening_runs (
      id UUID PRIMARY KEY, congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      created_by_user_id BIGINT NOT NULL REFERENCES users(id),
      execution_user_id BIGINT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL CHECK(status IN ('queued','running','paused','completed','cancelled')),
      target_countries TEXT[] NOT NULL, dictionary_version TEXT NOT NULL, policy_version INT NOT NULL,
      package_snapshots JSONB NOT NULL, use_luna BOOLEAN NOT NULL,
      lookup_limit INT NOT NULL CHECK(lookup_limit BETWEEN 0 AND 1000),
      lookup_count INT NOT NULL DEFAULT 0 CHECK(lookup_count>=0),
      generation INT NOT NULL DEFAULT 1, workflow_id TEXT, last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(id,congregation_id)
    )`)
    await client.query(`CREATE INDEX screening_runs_tenant_idx ON screening_runs(congregation_id,created_at DESC)`)
    await client.query(`CREATE TABLE screening_tasks (
      run_id UUID NOT NULL REFERENCES screening_runs(id) ON DELETE CASCADE,
      surname TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','working','done')),
      decision TEXT NOT NULL DEFAULT 'review' CHECK(decision IN ('keep','review','low_priority')),
      reason TEXT NOT NULL DEFAULT '', origins JSONB NOT NULL DEFAULT '[]', evidence_kind TEXT,
      lease_token UUID, lease_until TIMESTAMPTZ, attempts INT NOT NULL DEFAULT 0,
      PRIMARY KEY(run_id,surname)
    )`)
    await client.query(`CREATE TABLE screening_items (
      id BIGSERIAL PRIMARY KEY, run_id UUID NOT NULL, congregation_id BIGINT NOT NULL,
      package_id BIGINT NOT NULL, package_name TEXT NOT NULL, source_row INT NOT NULL,
      surname TEXT NOT NULL, contact JSONB NOT NULL,
      override_decision TEXT CHECK(override_decision IN ('keep','review','low_priority')),
      reviewed_by_user_id BIGINT REFERENCES users(id), reviewed_at TIMESTAMPTZ,
      UNIQUE(run_id,package_id,source_row),
      FOREIGN KEY(run_id,congregation_id) REFERENCES screening_runs(id,congregation_id) ON DELETE CASCADE,
      FOREIGN KEY(run_id,surname) REFERENCES screening_tasks(run_id,surname) ON DELETE CASCADE
    )`)
    await client.query(`CREATE INDEX screening_items_run_idx ON screening_items(congregation_id,run_id,id)`)
    await client.query(`CREATE TABLE screening_surname_evidence (
      surname TEXT NOT NULL, version INT NOT NULL, origins JSONB,
      lease_token UUID, lease_until TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(surname,version)
    )`)
  }
},{
  version:26,name:"screening throughput, backoff and timing",async run(client){
    await client.query(`ALTER TABLE screening_tasks
      ADD COLUMN contact_count INT NOT NULL DEFAULT 0 CHECK(contact_count>=0),
      ADD COLUMN resolution TEXT CHECK(resolution IN ('dictionary','manual_cache','evidence_cache','luna','failed','not_researched')),
      ADD COLUMN not_before TIMESTAMPTZ,
      ADD COLUMN last_outcome TEXT,
      ADD COLUMN last_http_status INT,
      ADD COLUMN last_duration_ms INT CHECK(last_duration_ms>=0),
      ADD COLUMN total_duration_ms BIGINT NOT NULL DEFAULT 0 CHECK(total_duration_ms>=0),
      ADD COLUMN researched_at TIMESTAMPTZ`)
    // Existing runs keep working; their surnames simply gain impact ordering.
    await client.query(`UPDATE screening_tasks t SET contact_count=counted.count
      FROM (SELECT run_id,surname,count(*)::int count FROM screening_items GROUP BY run_id,surname) counted
      WHERE counted.run_id=t.run_id AND counted.surname=t.surname`)
    await client.query(`CREATE INDEX screening_tasks_queue_idx ON screening_tasks(run_id,contact_count DESC,surname) WHERE status<>'done'`)
    await client.query(`CREATE INDEX screening_evidence_active_lease_idx ON screening_surname_evidence(lease_until) WHERE lease_until IS NOT NULL`)
    // One shared row records a provider-wide cooldown after rate limiting.
    await client.query(`CREATE TABLE screening_provider_state (
      id SMALLINT PRIMARY KEY CHECK(id=1), cooldown_until TIMESTAMPTZ, last_rate_limited_at TIMESTAMPTZ
    )`)
    await client.query(`INSERT INTO screening_provider_state(id) VALUES(1)`)
  }
},{
  version:27,name:"screening research model choice",async run(client){
    // Existing runs and cached evidence came from GPT-6 Luna.
    await client.query(`ALTER TABLE screening_runs ADD COLUMN research_model TEXT NOT NULL DEFAULT 'openai/gpt-6-luna'`)
    await client.query(`ALTER TABLE screening_surname_evidence ADD COLUMN research_model TEXT`)
  }
},{
  version:28,name:"screening evidence flags and admin corrections",async run(client){
    await client.query(`ALTER TABLE screening_tasks
      ADD COLUMN flag TEXT CHECK(flag IN ('thin_evidence','mixed_evidence')),
      ADD COLUMN corrected_at TIMESTAMPTZ,
      ADD COLUMN corrected_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`)
    // A workspace's own surname corrections, reused by its later screenings.
    await client.query(`CREATE TABLE screening_surname_corrections (
      congregation_id BIGINT NOT NULL REFERENCES congregations(id) ON DELETE CASCADE,
      surname TEXT NOT NULL CHECK(length(surname) BETWEEN 1 AND 120),
      origins JSONB NOT NULL CHECK(jsonb_typeof(origins)='array'),
      corrected_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(congregation_id,surname)
    )`)
  }
},{
  version:29,name:"dictionary suggestions from screening research",async run(client){
    await client.query(`CREATE TABLE dictionary_suggestion_dismissals (
      name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 120),
      dismissed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    await client.query(`CREATE INDEX screening_tasks_surname_idx ON screening_tasks(surname)`)
  }
},{
  version:30,name:"screening labels released with contact packages",async run(client){
    // Frozen Keep/Review/Low priority labels, one per package row, plus their counts.
    await client.query(`ALTER TABLE contact_packages ADD COLUMN screening JSONB`)
  }
}]

const LATEST_MIGRATION_VERSION = migrations[migrations.length - 1].version

let migrationPromise:Promise<void>|undefined
export function runMigrations(){if(!migrationPromise)migrationPromise=migrate().catch(error=>{migrationPromise=undefined;throw error});return migrationPromise}

async function migrate(){
  const client=await pool.connect()
  let migrationLockHeld=false
  try{
    // Most serverless invocations start in a fresh process. Avoid taking the
    // advisory lock and replaying bootstrap DDL when the database is current.
    // The locked path below still performs the authoritative second check.
    try {
      const current=await client.query<{version:number|null}>(`SELECT max(version)::int version FROM schema_migrations`)
      if(current.rows[0]?.version===LATEST_MIGRATION_VERSION)return
    } catch(error:any) {
      if(error?.code!=="42P01")throw error
    }
    await client.query(`SELECT pg_advisory_lock(hashtext('search-helper-schema-migrations'))`)
    migrationLockHeld=true
    await bootstrapLegacyTables(client)
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations(version INT PRIMARY KEY,name TEXT NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    const applied=await client.query<{version:number}>(`SELECT version FROM schema_migrations`); const versions=new Set(applied.rows.map(r=>r.version))
    for(const migration of migrations){if(versions.has(migration.version))continue;await client.query('BEGIN');try{await migration.run(client);await client.query(`INSERT INTO schema_migrations(version,name) VALUES($1,$2)`,[migration.version,migration.name]);await client.query('COMMIT')}catch(error){await client.query('ROLLBACK');throw error}}
  } finally {if(migrationLockHeld)await client.query(`SELECT pg_advisory_unlock(hashtext('search-helper-schema-migrations'))`).catch(()=>undefined);client.release()}
}
