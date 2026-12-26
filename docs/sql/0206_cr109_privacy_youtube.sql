-- 0206_cr109_privacy_youtube.sql — CR-109: film z YouTube na stronie głównej.
-- Ręczna, powtarzalna. Wymaga 0182. Dodaje tylko wiersz z nową wersją Polityki Prywatności (poprawka redakcyjna, bez ponownej akceptacji).
-- Uruchom PRZED wypchnięciem frontendu: LEGAL_VERSIONS.privacy = '2026-12-26' musi istnieć w bazie, inaczej zgoda nowego gracza nie zapisze tej wersji.
BEGIN;
INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
VALUES ('privacy', '2026-12-26', now(), false, 'The landing page can play a film from YouTube (Google). Nothing is loaded from YouTube until you press Play.')
ON CONFLICT (doc, version) DO NOTHING;
COMMIT;
-- Test:     SELECT doc, version, requires_acceptance FROM public.legal_versions ORDER BY effective_at DESC LIMIT 3;
-- Rollback: przywróć LEGAL_VERSIONS.privacy w kodzie; wiersz może zostać (user_consents ma do niego klucz obcy).
