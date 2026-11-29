"""Local lexical database API and static web app."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import errno
import json
from pathlib import Path
import sqlite3
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "sinmin.sqlite3"
APP = ROOT / "app"


def connect():
    db = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def rows(db, sql, params=()):
    return [dict(row) for row in db.execute(sql, params)]


def primary_spelling(db, lexeme_id):
    row = db.execute(
        "SELECT spelling FROM spellings WHERE lexeme_id = ? ORDER BY is_primary DESC, id LIMIT 1",
        (lexeme_id,),
    ).fetchone()
    return row["spelling"] if row else ""


def search(db, query, offset=0):
    query = query.strip()[:80]
    if query:
        # Escape LIKE metacharacters so user input is searched literally.
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        matches = rows(db, """
            SELECT DISTINCT l.id, l.language
            FROM lexemes l
            WHERE EXISTS (
                SELECT 1 FROM spellings s
                WHERE s.lexeme_id = l.id AND s.spelling LIKE ? ESCAPE '\\'
            ) OR EXISTS (
                SELECT 1 FROM pos_groups p JOIN pronunciations r ON r.pos_group_id = p.id
                WHERE p.lexeme_id = l.id AND r.reading LIKE ? ESCAPE '\\'
            )
            ORDER BY l.id LIMIT 50 OFFSET ?
        """, (pattern, pattern, offset))
        total = db.execute("""
            SELECT COUNT(*) FROM lexemes l
            WHERE EXISTS (
                SELECT 1 FROM spellings s
                WHERE s.lexeme_id = l.id AND s.spelling LIKE ? ESCAPE '\\'
            ) OR EXISTS (
                SELECT 1 FROM pos_groups p JOIN pronunciations r ON r.pos_group_id = p.id
                WHERE p.lexeme_id = l.id AND r.reading LIKE ? ESCAPE '\\'
            )
        """, (pattern, pattern)).fetchone()[0]
    else:
        matches = rows(db, "SELECT id, language FROM lexemes ORDER BY id LIMIT 50 OFFSET ?", (offset,))
        total = db.execute("SELECT COUNT(*) FROM lexemes").fetchone()[0]

    result = []
    for item in matches:
        lexeme_id = item["id"]
        readings = [r["reading"] for r in rows(db, """
            SELECT DISTINCT r.reading FROM pronunciations r
            JOIN pos_groups p ON p.id = r.pos_group_id
            WHERE p.lexeme_id = ? ORDER BY r.sort_order, r.id
        """, (lexeme_id,))]
        pos = [r["part_of_speech"] for r in rows(db,
            "SELECT DISTINCT part_of_speech FROM pos_groups WHERE lexeme_id = ? ORDER BY sort_order, id",
            (lexeme_id,))]
        definition = db.execute("""
            SELECT d.definition FROM sense_definitions d
            JOIN senses se ON se.id = d.sense_id
            JOIN pos_groups p ON p.id = se.pos_group_id
            WHERE p.lexeme_id = ? AND d.language = 'zh'
            ORDER BY p.sort_order, se.sort_order, d.sort_order LIMIT 1
        """, (lexeme_id,)).fetchone()
        result.append({
            "id": lexeme_id,
            "spelling": primary_spelling(db, lexeme_id),
            "readings": readings,
            "parts_of_speech": pos,
            "preview": definition["definition"] if definition else "",
        })
    return result, total


def detail(db, lexeme_id):
    lexeme = db.execute("SELECT * FROM lexemes WHERE id = ?", (lexeme_id,)).fetchone()
    if lexeme is None:
        return None
    result = dict(lexeme)
    result["spellings"] = rows(db,
        "SELECT spelling, kind, is_primary FROM spellings WHERE lexeme_id = ? ORDER BY is_primary DESC, id",
        (lexeme_id,))
    result["pos_groups"] = []
    for pos in rows(db,
        "SELECT * FROM pos_groups WHERE lexeme_id = ? ORDER BY sort_order, id", (lexeme_id,)):
        pos_id = pos["id"]
        pos["pronunciations"] = rows(db,
            "SELECT id, reading, accent_note, audio_url FROM pronunciations WHERE pos_group_id = ? ORDER BY sort_order, id",
            (pos_id,))
        pos["forms"] = rows(db,
            "SELECT form, form_type, linked_lexeme_id FROM forms WHERE pos_group_id = ? ORDER BY id",
            (pos_id,))
        pos["senses"] = []
        for sense in rows(db,
            "SELECT * FROM senses WHERE pos_group_id = ? ORDER BY sort_order, id", (pos_id,)):
            sense_id = sense["id"]
            sense["pronunciation_ids"] = [r["pronunciation_id"] for r in rows(db,
                "SELECT pronunciation_id FROM sense_pronunciations WHERE sense_id = ?", (sense_id,))]
            sense["definitions"] = rows(db,
                "SELECT language, definition FROM sense_definitions WHERE sense_id = ? ORDER BY sort_order, id",
                (sense_id,))
            sense["examples"] = rows(db,
                "SELECT sentence, translation_zh, source_note FROM examples WHERE sense_id = ? ORDER BY id",
                (sense_id,))
            sense["relations"] = rows(db, """
                SELECT sr.to_sense_id, sr.relation_type, sr.note, p.lexeme_id
                FROM sense_relations sr
                JOIN senses target ON target.id = sr.to_sense_id
                JOIN pos_groups p ON p.id = target.pos_group_id
                WHERE sr.from_sense_id = ?
            """, (sense_id,))
            pos["senses"].append(sense)
        result["pos_groups"].append(pos)
    result["relations"] = rows(db, """
        SELECT to_lexeme_id, relation_type, note
        FROM lexeme_relations WHERE from_lexeme_id = ? ORDER BY relation_type
    """, (lexeme_id,))
    for relation in result["relations"]:
        relation["spelling"] = primary_spelling(db, relation["to_lexeme_id"])
    result["extensions"] = rows(db,
        "SELECT content_type, title, body, source_url FROM lexeme_extensions WHERE lexeme_id = ? ORDER BY sort_order, id",
        (lexeme_id,))
    source = db.execute("""
        SELECT source_file, source_page, review_status
        FROM source_entries WHERE lexeme_id = ?
    """, (lexeme_id,)).fetchone()
    result["source"] = dict(source) if source else None
    return result


class Handler(BaseHTTPRequestHandler):
    def send_bytes(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, payload, status=200):
        self.send_bytes(json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                        "application/json; charset=utf-8", status)

    def do_GET(self):
        url = urlsplit(self.path)
        path = unquote(url.path)
        if path.startswith("/api/"):
            try:
                with connect() as db:
                    if path == "/api/health":
                        return self.send_json({"ok": True})
                    if path == "/api/search":
                        params = parse_qs(url.query)
                        query = params.get("q", [""])[0]
                        try:
                            offset = max(0, int(params.get("offset", ["0"])[0]))
                        except ValueError:
                            return self.send_json({"error": "Invalid offset"}, 400)
                        results, total = search(db, query, offset)
                        return self.send_json({"query": query, "offset": offset,
                                               "total": total, "results": results})
                    if path.startswith("/api/lexemes/"):
                        id_text = path.removeprefix("/api/lexemes/")
                        if "/" in id_text:
                            return self.send_json({"error": "Not found"}, 404)
                        try:
                            lexeme_id = int(id_text)
                        except ValueError:
                            return self.send_json({"error": "Invalid lexeme ID"}, 400)
                        item = detail(db, lexeme_id)
                        return self.send_json(item, 200) if item else self.send_json({"error": "Not found"}, 404)
                return self.send_json({"error": "Not found"}, 404)
            except sqlite3.Error as exc:
                return self.send_json({"error": str(exc)}, 500)

        files = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/index.html": ("index.html", "text/html; charset=utf-8"),
            "/styles.css": ("styles.css", "text/css; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
        }
        if path not in files:
            return self.send_bytes(b"Not found", "text/plain; charset=utf-8", 404)
        filename, content_type = files[path]
        self.send_bytes((APP / filename).read_bytes(), content_type)

if __name__ == "__main__":
    if not DB_PATH.exists():
        raise SystemExit("数据库不存在。请先运行 python3 seed.py")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", 8765), Handler)
    except OSError as exc:
        if exc.errno != errno.EADDRINUSE:
            raise
        raise SystemExit(
            "8765 端口已被占用。SinMin 如果已经在运行，请直接打开 "
            "http://127.0.0.1:8765；如需重启，请先停止旧服务。"
        ) from None
    print("SinMin 本地网页：http://127.0.0.1:8765", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
