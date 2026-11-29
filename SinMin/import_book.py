"""Import conservative Japanese headword/reading/gloss pairs from the supplied PDF.

The book lays furigana in separate PDF text spans. This importer uses span
coordinates, and deliberately skips entries whose reading or short gloss cannot
be reconstructed with confidence. It does not copy the book's example sentences.
"""

import argparse
from dataclasses import dataclass
from pathlib import Path
import re
import sqlite3

import pymupdf


ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "sinmin.sqlite3"
PINK = 0xEC008C
WORD_RE = re.compile(r"^[ぁ-ゖァ-ヿ一-鿿々〆ヶー]+$")
KANA_RE = re.compile(r"^[ぁ-ゖァ-ヿー]+$")
KANJI_RE = re.compile(r"[一-鿿々〆ヶ]")
ACCENTS = "⓪①②③④⑤⑥⑦⑧⑨⑩"


@dataclass(frozen=True)
class Candidate:
    spelling: str
    reading: str
    pos: str
    gloss: str
    page: int
    grammar_marker: str = ""


def clean(text):
    return re.sub(r"[\x00-\x1f\s\u2003]", "", text)


def same_row(a, b):
    return abs(a["bbox"][1] - b["bbox"][1]) < 5.5


def page_candidates(page, page_number):
    spans = [span for block in page.get_text("dict")["blocks"]
             for line in block.get("lines", []) for span in line["spans"]]
    headings = []
    for span in spans:
        heading = clean(span["text"])
        if heading in ("◎名词", "◎动词", "◎形容词", "◎副词"):
            headings.append((span["bbox"][0] >= 230, span["bbox"][1], heading))
    bases = [s for s in spans if s["color"] == PINK and 10.2 <= s["size"] <= 10.8
             and 50 < s["bbox"][1] < 615 and 60 < s["bbox"][0] < 430
             and clean(s["text"])]
    groups = []
    for column in (0, 1):
        column_bases = sorted(
            (s for s in bases if (s["bbox"][0] >= 230) == bool(column)),
            key=lambda s: (s["bbox"][1], s["bbox"][0]),
        )
        for span in column_bases:
            matching = [group for group in groups if same_row(group[0], span)
                        and abs(span["bbox"][0] - group[-1]["bbox"][2]) < 5.0]
            if matching:
                matching[-1].append(span)
            else:
                groups.append([span])

    for group in groups:
        spelling = clean("".join(s["text"] for s in group))
        if not 1 <= len(spelling) <= 14 or not WORD_RE.fullmatch(spelling):
            continue
        group.sort(key=lambda s: s["bbox"][0])
        first_y = group[0]["bbox"][1]
        left = group[0]["bbox"][0]
        right = group[-1]["bbox"][2]
        # A ruby span ends at the main text's top edge and visually overlaps it.
        ruby = [s for s in spans if s["color"] == PINK and 5.0 <= s["size"] <= 5.6
                and any(abs(s["bbox"][3] - base["bbox"][1]) < 1.4 for base in group)
                and s["bbox"][2] > left - 2 and s["bbox"][0] < right + 2]
        assignments = {i: [] for i in range(len(group))}
        for rt in ruby:
            best = max(range(len(group)), key=lambda i: max(0, min(rt["bbox"][2], group[i]["bbox"][2])
                                                     - max(rt["bbox"][0], group[i]["bbox"][0])))
            assignments[best].append(rt)
        reading_parts = []
        valid = True
        for i, base in enumerate(group):
            base_text = clean(base["text"])
            rubies = sorted(assignments[i], key=lambda s: s["bbox"][0])
            if rubies:
                # Mixed text in one span needs character-level alignment; skip it.
                if len(base_text) != 1 or not KANJI_RE.fullmatch(base_text):
                    valid = False
                    break
                reading_parts.append(clean("".join(s["text"] for s in rubies)))
            elif KANJI_RE.search(base_text):
                valid = False
                break
            else:
                reading_parts.append(base_text)
        if not valid:
            continue
        reading = "".join(reading_parts)
        if not KANA_RE.fullmatch(reading) or len(reading) > 24:
            continue

        column_end = 229 if left < 230 else 424
        rest = [s for s in spans if s["color"] != PINK and 9.0 <= s["size"] <= 11.0
                and abs(s["bbox"][1] - first_y) < 2.0
                and right - 1 <= s["bbox"][0] < column_end]
        rest.sort(key=lambda s: s["bbox"][0])
        raw = clean("".join(s["text"] for s in rest))
        metadata = re.match(rf"^[{ACCENTS}]+(?:〔([^〕]+)〕)?", raw)
        if not metadata:
            continue
        marker = metadata.group(1) or ""
        gloss = raw[metadata.end():]
        if "。" not in gloss or any(sign in gloss for sign in "❶❷❸◉～⇔"):
            continue
        gloss = gloss.split("。", 1)[0].strip("。· ") + "。"
        if not 2 <= len(gloss) <= 45:
            continue
        if "ナ" in marker or "イ" in marker:
            pos = "adjective"
        elif any(tag in marker for tag in ("Ⅰ", "Ⅱ", "Ⅲ", "Ⅳ", "動")):
            pos = "verb"
        elif "副" in marker:
            pos = "adverb"
        elif any(tag in marker for tag in ("接", "感", "連体")):
            continue  # These need a more precise POS model.
        else:
            prior = [name for right_col, y, name in headings
                     if right_col == (left >= 230) and y < first_y]
            if not prior:
                continue
            pos = {"◎名词": "noun", "◎动词": "verb", "◎形容词": "adjective",
                   "◎副词": "adverb"}[prior[-1]]
        yield Candidate(spelling, reading, pos, gloss, page_number, marker)


def collect(pdf_path):
    document = pymupdf.open(pdf_path)
    result = []
    seen = set()
    for index in range(document.page_count):
        for candidate in page_candidates(document[index], index + 1):
            key = (candidate.spelling, candidate.reading, candidate.pos)
            if key not in seen:
                seen.add(key)
                result.append(candidate)
    return result


def import_candidates(pdf_path, candidates):
    with sqlite3.connect(DB_PATH) as db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("""CREATE TABLE IF NOT EXISTS source_entries (
          lexeme_id INTEGER PRIMARY KEY REFERENCES lexemes(id) ON DELETE CASCADE,
          source_file TEXT NOT NULL,
          source_page INTEGER NOT NULL,
          extraction_method TEXT NOT NULL,
          review_status TEXT NOT NULL DEFAULT 'needs_review'
        )""")
        existing = set(db.execute("""
          SELECT s.spelling, r.reading, p.part_of_speech
          FROM spellings s JOIN pos_groups p ON p.lexeme_id = s.lexeme_id
          JOIN pronunciations r ON r.pos_group_id = p.id
        """).fetchall())
        imported_groups = {
            (spelling, reading, pos): (pos_id, grammar_note or "")
            for spelling, reading, pos, pos_id, grammar_note in db.execute("""
              SELECT s.spelling, r.reading, p.part_of_speech, p.id, p.grammar_note
              FROM source_entries se
              JOIN spellings s ON s.lexeme_id = se.lexeme_id
              JOIN pos_groups p ON p.lexeme_id = se.lexeme_id
              JOIN pronunciations r ON r.pos_group_id = p.id
            """)
        }
        added = 0
        updated = 0
        for item in candidates:
            key = (item.spelling, item.reading, item.pos)
            if key in existing:
                group = imported_groups.get(key)
                if group and item.grammar_marker and group[1] != item.grammar_marker:
                    db.execute("UPDATE pos_groups SET grammar_note = ? WHERE id = ?",
                               (item.grammar_marker, group[0]))
                    updated += 1
                continue
            cursor = db.execute("INSERT INTO lexemes(language, editorial_note) VALUES ('ja', ?)",
                                (f"PDF 初步导入，第 {item.page} 页；待复核",))
            lexeme_id = cursor.lastrowid
            db.execute("INSERT INTO spellings(lexeme_id, spelling, is_primary) VALUES (?, ?, 1)",
                       (lexeme_id, item.spelling))
            cursor = db.execute("""INSERT INTO pos_groups(lexeme_id, part_of_speech, grammar_note)
                                VALUES (?, ?, ?)""",
                                (lexeme_id, item.pos, item.grammar_marker or None))
            pos_id = cursor.lastrowid
            db.execute("INSERT INTO pronunciations(pos_group_id, reading) VALUES (?, ?)",
                       (pos_id, item.reading))
            cursor = db.execute("INSERT INTO senses(pos_group_id, sort_order) VALUES (?, 1)", (pos_id,))
            sense_id = cursor.lastrowid
            db.execute("""INSERT INTO sense_pronunciations(sense_id, pronunciation_id)
                       SELECT ?, id FROM pronunciations WHERE pos_group_id = ?""", (sense_id, pos_id))
            db.execute("INSERT INTO sense_definitions(sense_id, language, definition) VALUES (?, 'zh', ?)",
                       (sense_id, item.gloss))
            db.execute("""INSERT INTO source_entries(lexeme_id, source_file, source_page, extraction_method)
                       VALUES (?, ?, ?, 'pdf_spans_v1')""",
                       (lexeme_id, pdf_path.name, item.page))
            existing.add(key)
            added += 1
    return added, updated


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    candidates = collect(args.pdf)
    print(f"识别到 {len(candidates)} 条不重复的候选词条")
    for item in candidates[:25]:
        print(f"第{item.page}页  {item.spelling}（{item.reading}） {item.pos}: {item.gloss}")
    if not args.dry_run:
        added, updated = import_candidates(args.pdf, candidates)
        print(f"新增 {added} 条，补全语法分类 {updated} 条；所有 PDF 条目均标记为待复核")
