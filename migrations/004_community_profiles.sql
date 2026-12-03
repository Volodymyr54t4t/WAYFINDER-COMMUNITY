CREATE TABLE IF NOT EXISTS user_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  avatar_path TEXT,
  bio TEXT NOT NULL DEFAULT '' CHECK (char_length(bio) <= 280),
  city TEXT NOT NULL DEFAULT '' CHECK (char_length(city) <= 100),
  profile_visibility TEXT NOT NULL DEFAULT 'public' CHECK (profile_visibility IN ('public','members','private')),
  show_city BOOLEAN NOT NULL DEFAULT true,
  reputation_score INTEGER NOT NULL DEFAULT 0 CHECK (reputation_score >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO user_profiles(user_id,username)
SELECT id,'member_'||substr(replace(id::text,'-',''),1,10) FROM users
ON CONFLICT(user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS community_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('place_added','place_confirmed','report_created','report_confirmed','report_resolved','clarification_accepted','achievement_earned')),
  place_id UUID REFERENCES places(id) ON DELETE SET NULL,
  report_id UUID REFERENCES reports(id) ON DELETE SET NULL,
  achievement_id UUID,
  source_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(place_id,report_id) <= 1)
);
CREATE INDEX IF NOT EXISTS community_events_feed_idx ON community_events(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS community_events_actor_idx ON community_events(actor_id,created_at DESC);

CREATE TABLE IF NOT EXISTS reputation_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points INTEGER NOT NULL CHECK (points > 0 AND points <= 100),
  reason TEXT NOT NULL CHECK (reason IN ('verified_place','report_confirmed','report_resolved','clarification_help')),
  source_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reputation_user_time_idx ON reputation_transactions(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS achievements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  criteria TEXT NOT NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0
);
INSERT INTO achievements(slug,name,description,criteria,sort_order) VALUES
 ('first_contribution','Перший внесок','Ваш внесок отримав підтвердження спільноти.','Отримати перший репутаційний бал за перевірену дію.',1),
 ('accessibility_explorer','Дослідник доступності','Кілька перевірених спостережень допомогли зробити карту точнішою.','Набрати п’ять перевірених внесків. Створення неперевірених записів не враховується.',2),
 ('community_helper','Помічник спільноти','Ви допомогли доповнити важливу інформацію.','Три рази надати уточнення, після якого звернення прийняли до подальшого розгляду.',3),
 ('verified_contributor','Перевірений учасник','Ваші внески неодноразово пройшли перевірку.','Отримати три підтверджені внески.',4),
 ('problem_solver','Розв’язувач проблем','Ваше повідомлення допомогло відзначити вирішену проблему.','Мати щонайменше одне звернення, позначене модератором як вирішене.',5),
 ('local_champion','Локальний активіст','Ви допомагаєте громаді свого міста.','Вказати місто у профілі та набрати п’ять перевірених внесків.',6)
ON CONFLICT(slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS user_achievements (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id UUID NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,achievement_id)
);

ALTER TABLE community_events DROP CONSTRAINT IF EXISTS community_events_achievement_id_fkey;
ALTER TABLE community_events ADD CONSTRAINT community_events_achievement_id_fkey FOREIGN KEY(achievement_id) REFERENCES achievements(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS community_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES community_events(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES community_comments(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 2 AND 1000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','hidden','deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_comments_event_idx ON community_comments(event_id,created_at) WHERE status='active';

CREATE TABLE IF NOT EXISTS community_reactions (
  event_id UUID NOT NULL REFERENCES community_events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL CHECK (reaction IN ('support','useful','thanks')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(event_id,user_id)
);

CREATE TABLE IF NOT EXISTS content_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id UUID REFERENCES community_events(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES community_comments(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('spam','harassment','private_information','misinformation','other')),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewed','dismissed')),
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  CHECK ((event_id IS NOT NULL)::int + (comment_id IS NOT NULL)::int = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS content_reports_event_reporter_idx ON content_reports(reporter_id,event_id) WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS content_reports_comment_reporter_idx ON content_reports(reporter_id,comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_reports_pending_idx ON content_reports(created_at) WHERE status='pending';

CREATE OR REPLACE FUNCTION wayfinder_evaluate_achievements(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE verified_count INTEGER; helper_count INTEGER; resolved_count INTEGER; has_points BOOLEAN; has_city BOOLEAN;
BEGIN
 SELECT count(*) FILTER (WHERE reason IN ('verified_place','report_confirmed','report_resolved')),
        count(*) FILTER (WHERE reason='clarification_help'),
        count(*) FILTER (WHERE reason='report_resolved'),
        count(*)>0
 INTO verified_count,helper_count,resolved_count,has_points
 FROM reputation_transactions WHERE user_id=p_user;
 SELECT city<>'' INTO has_city FROM user_profiles WHERE user_id=p_user;
 INSERT INTO user_achievements(user_id,achievement_id)
 SELECT p_user,a.id FROM achievements a WHERE
  (a.slug='first_contribution' AND has_points) OR
  (a.slug='accessibility_explorer' AND verified_count>=5) OR
  (a.slug='community_helper' AND helper_count>=3) OR
  (a.slug='verified_contributor' AND verified_count>=3) OR
  (a.slug='problem_solver' AND resolved_count>=1) OR
  (a.slug='local_champion' AND has_city AND verified_count>=5)
 ON CONFLICT(user_id,achievement_id) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION wayfinder_grant_reputation(p_user UUID,p_points INTEGER,p_reason TEXT,p_source TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE inserted_id UUID;
BEGIN
 IF p_user IS NULL OR p_points NOT BETWEEN 1 AND 100 OR p_reason NOT IN ('verified_place','report_confirmed','report_resolved','clarification_help') THEN RETURN FALSE; END IF;
 INSERT INTO reputation_transactions(user_id,points,reason,source_key) VALUES(p_user,p_points,p_reason,p_source)
 ON CONFLICT(source_key) DO NOTHING RETURNING id INTO inserted_id;
 IF inserted_id IS NULL THEN RETURN FALSE; END IF;
 UPDATE user_profiles SET reputation_score=reputation_score+p_points,updated_at=now() WHERE user_id=p_user;
 PERFORM wayfinder_evaluate_achievements(p_user);
 RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION wayfinder_award_achievement_event() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE slug_value TEXT;
BEGIN
 SELECT slug INTO slug_value FROM achievements WHERE id=NEW.achievement_id;
 INSERT INTO community_events(actor_id,event_type,achievement_id,source_key,description)
 VALUES(NEW.user_id,'achievement_earned',NEW.achievement_id,'achievement:'||NEW.user_id::text||':'||slug_value,'Отримано досягнення «'||(SELECT name FROM achievements WHERE id=NEW.achievement_id)||'».')
 ON CONFLICT(source_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER user_achievement_feed_event AFTER INSERT ON user_achievements FOR EACH ROW EXECUTE FUNCTION wayfinder_award_achievement_event();

CREATE OR REPLACE FUNCTION wayfinder_user_profile_defaults() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO user_profiles(user_id,username) VALUES(NEW.id,'member_'||substr(replace(NEW.id::text,'-',''),1,10)) ON CONFLICT(user_id) DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_create_profile ON users;
CREATE TRIGGER users_create_profile AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION wayfinder_user_profile_defaults();

CREATE OR REPLACE FUNCTION wayfinder_record_place_activity() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  INSERT INTO community_events(actor_id,event_type,place_id,source_key,description) VALUES(NEW.created_by,'place_added',NEW.id,'place_added:'||NEW.id::text,'Додано об’єкт доступності «'||NEW.name||'».') ON CONFLICT(source_key) DO NOTHING;
 ELSIF NEW.verification_status='confirmed' AND OLD.verification_status IS DISTINCT FROM 'confirmed' THEN
  INSERT INTO community_events(actor_id,event_type,place_id,source_key,description) VALUES(NEW.created_by,'place_confirmed',NEW.id,'place_confirmed:'||NEW.id::text,'Об’єкт «'||NEW.name||'» пройшов перевірку.') ON CONFLICT(source_key) DO NOTHING;
  PERFORM wayfinder_grant_reputation(NEW.created_by,10,'verified_place','place_verified:'||NEW.id::text);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER places_community_activity_insert AFTER INSERT ON places FOR EACH ROW EXECUTE FUNCTION wayfinder_record_place_activity();
CREATE TRIGGER places_community_activity_update AFTER UPDATE OF verification_status ON places FOR EACH ROW EXECUTE FUNCTION wayfinder_record_place_activity();

CREATE OR REPLACE FUNCTION wayfinder_record_report_activity() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(NEW.created_by,'report_created',NEW.id,'report_created:'||NEW.id::text,'Нове повідомлення про перешкоду: «'||NEW.title||'».') ON CONFLICT(source_key) DO NOTHING;
 ELSE
  IF NEW.status='confirmed' AND OLD.status IS DISTINCT FROM 'confirmed' THEN
   INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(NEW.created_by,'report_confirmed',NEW.id,'report_confirmed:'||NEW.id::text,'Повідомлення «'||NEW.title||'» підтверджене модерацією.') ON CONFLICT(source_key) DO NOTHING;
   PERFORM wayfinder_grant_reputation(NEW.created_by,4,'report_confirmed','report_confirmed:'||NEW.id::text);
  END IF;
  IF NEW.status='resolved' AND OLD.status IS DISTINCT FROM 'resolved' THEN
   INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(NEW.created_by,'report_resolved',NEW.id,'report_resolved:'||NEW.id::text,'Проблему зі звернення «'||NEW.title||'» позначено як вирішену.') ON CONFLICT(source_key) DO NOTHING;
   PERFORM wayfinder_grant_reputation(NEW.created_by,6,'report_resolved','report_resolved:'||NEW.id::text);
  END IF;
  IF OLD.status='needs_info' AND NEW.status='review' AND EXISTS(SELECT 1 FROM report_events e WHERE e.report_id=NEW.id AND e.event_type='reporter_reply') THEN
   INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(NEW.created_by,'clarification_accepted',NEW.id,'clarification_accepted:'||NEW.id::text,'Уточнення до звернення прийнято до розгляду.') ON CONFLICT(source_key) DO NOTHING;
   PERFORM wayfinder_grant_reputation(NEW.created_by,2,'clarification_help','clarification_help:'||NEW.id::text);
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reports_community_activity_insert AFTER INSERT ON reports FOR EACH ROW EXECUTE FUNCTION wayfinder_record_report_activity();
CREATE TRIGGER reports_community_activity_update AFTER UPDATE OF status ON reports FOR EACH ROW EXECUTE FUNCTION wayfinder_record_report_activity();

CREATE OR REPLACE FUNCTION wayfinder_award_existing_place(p_id UUID) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE p places%ROWTYPE;
BEGIN SELECT * INTO p FROM places WHERE id=p_id; IF FOUND AND p.verification_status='confirmed' THEN
 INSERT INTO community_events(actor_id,event_type,place_id,source_key,description) VALUES(p.created_by,'place_confirmed',p.id,'place_confirmed:'||p.id::text,'Об’єкт «'||p.name||'» пройшов перевірку.') ON CONFLICT(source_key) DO NOTHING;
 PERFORM wayfinder_grant_reputation(p.created_by,10,'verified_place','place_verified:'||p.id::text);
END IF; END $$;

INSERT INTO community_events(actor_id,event_type,place_id,source_key,description,created_at)
SELECT p.created_by,'place_added',p.id,'place_added:'||p.id::text,'Додано об’єкт доступності «'||p.name||'».',p.created_at FROM places p ON CONFLICT(source_key) DO NOTHING;
INSERT INTO community_events(actor_id,event_type,report_id,source_key,description,created_at)
SELECT r.created_by,'report_created',r.id,'report_created:'||r.id::text,'Нове повідомлення про перешкоду: «'||r.title||'».',r.created_at FROM reports r ON CONFLICT(source_key) DO NOTHING;
DO $$ DECLARE p RECORD; r RECORD; BEGIN
 FOR p IN SELECT id FROM places WHERE verification_status='confirmed' LOOP PERFORM wayfinder_award_existing_place(p.id); END LOOP;
 FOR r IN SELECT id,created_by,title,status FROM reports WHERE status IN ('confirmed','resolved') LOOP
  IF r.status IN ('confirmed','resolved') THEN
   INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(r.created_by,'report_confirmed',r.id,'report_confirmed:'||r.id::text,'Повідомлення «'||r.title||'» підтверджене модерацією.') ON CONFLICT(source_key) DO NOTHING;
   PERFORM wayfinder_grant_reputation(r.created_by,4,'report_confirmed','report_confirmed:'||r.id::text);
  END IF;
  IF r.status='resolved' THEN
   INSERT INTO community_events(actor_id,event_type,report_id,source_key,description) VALUES(r.created_by,'report_resolved',r.id,'report_resolved:'||r.id::text,'Проблему зі звернення «'||r.title||'» позначено як вирішену.') ON CONFLICT(source_key) DO NOTHING;
   PERFORM wayfinder_grant_reputation(r.created_by,6,'report_resolved','report_resolved:'||r.id::text);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wayfinder_check_comment_parent() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM community_comments p WHERE p.id=NEW.parent_id AND p.event_id=NEW.event_id) THEN
  RAISE EXCEPTION 'Parent comment must belong to the same activity';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER community_comment_parent_guard BEFORE INSERT OR UPDATE OF parent_id,event_id ON community_comments FOR EACH ROW EXECUTE FUNCTION wayfinder_check_comment_parent();
