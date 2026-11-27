"""Create the small, hand-written Japanese sample database."""

from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "sinmin.sqlite3"


def add_lexeme(db, spelling, reading, definitions, *, pos="noun", note=None, grammar=None):
    cursor = db.execute("INSERT INTO lexemes(language, editorial_note) VALUES ('ja', ?)", (note,))
    lexeme_id = cursor.lastrowid
    db.execute(
        "INSERT INTO spellings(lexeme_id, spelling, is_primary) VALUES (?, ?, 1)",
        (lexeme_id, spelling),
    )
    cursor = db.execute(
        "INSERT INTO pos_groups(lexeme_id, part_of_speech, grammar_note) VALUES (?, ?, ?)",
        (lexeme_id, pos, grammar),
    )
    pos_id = cursor.lastrowid
    cursor = db.execute(
        "INSERT INTO pronunciations(pos_group_id, reading) VALUES (?, ?)",
        (pos_id, reading),
    )
    pronunciation_id = cursor.lastrowid
    sense_ids = []
    for order, (ja, zh, example, example_zh) in enumerate(definitions, 1):
        cursor = db.execute(
            "INSERT INTO senses(pos_group_id, sort_order) VALUES (?, ?)",
            (pos_id, order),
        )
        sense_id = cursor.lastrowid
        sense_ids.append(sense_id)
        db.execute(
            "INSERT INTO sense_pronunciations VALUES (?, ?)",
            (sense_id, pronunciation_id),
        )
        db.executemany(
            "INSERT INTO sense_definitions(sense_id, language, definition) VALUES (?, ?, ?)",
            [(sense_id, "ja", ja), (sense_id, "zh", zh)],
        )
        db.execute(
            "INSERT INTO examples(sense_id, sentence, translation_zh, source_note) VALUES (?, ?, ?, ?)",
            (sense_id, example, example_zh, "为本项目编写的示例句"),
        )
    return lexeme_id, pos_id, sense_ids


def create_database():
    if DB_PATH.exists():
        raise SystemExit(f"数据库已存在，不会覆盖：{DB_PATH}")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    try:
        db.execute("PRAGMA foreign_keys = ON")
        db.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
        with db:
            add_lexeme(db, "生物", "せいぶつ", [
                ("生命をもつもの。", "具有生命的个体。", "池にはさまざまな生物がいる。", "池塘里有各种生物。"),
                ("学校で学ぶ生物学の科目。", "学校课程中的生物学科。", "明日は生物の試験がある。", "明天有生物考试。"),
            ], note="与「なまもの」同表记，作为独立词条编排")
            add_lexeme(db, "生物", "なまもの", [
                ("加熱していない、傷みやすい食べ物。", "未经加热、容易变质的食物。", "生物は冷蔵庫に入れてください。", "请把生鲜食品放进冰箱。"),
            ], note="与「せいぶつ」同表记，作为独立词条编排")
            _, _, keii_senses = add_lexeme(db, "経緯", "けいい", [
                ("物事が現在に至るまでの事情や過程。", "事情发展至今的经过。", "計画が変更された経緯を説明する。", "说明计划变更的经过。"),
                ("経糸と緯糸。また、縦と横。", "经线和纬线；纵与横。", "布の経緯を調べる。", "检查布料的经纬。"),
            ])
            _, _, ikisatsu_senses = add_lexeme(db, "経緯", "いきさつ", [
                ("物事が起こってから現在までの成り行きや事情。", "事情的来龙去脉和内情。", "そのいきさつを詳しく話した。", "详细讲述了事情的来龙去脉。"),
            ])
            hashiru_id, hashiru_pos, _ = add_lexeme(db, "走る", "はしる", [
                ("足を速く動かして進む。", "快速迈步前进；跑。", "毎朝、公園を走る。", "每天早晨在公园跑步。"),
                ("乗り物が進む。", "车辆等行驶。", "この道をバスが走る。", "公交车在这条路上行驶。"),
            ], pos="verb", grammar="五段活用・ラ行")
            hashiri_id, _, _ = add_lexeme(db, "走り", "はしり", [
                ("走ること。また、その動き方。", "跑步；跑的动作或方式。", "彼の走りは力強い。", "他的跑姿很有力。"),
            ])
            db.executemany(
                "INSERT INTO forms(pos_group_id, form, form_type, linked_lexeme_id) VALUES (?, ?, ?, ?)",
                [
                    (hashiru_pos, "走り", "连用形", hashiri_id),
                    (hashiru_pos, "走った", "过去形", None),
                    (hashiru_pos, "走って", "て形", None),
                ],
            )
            db.execute(
                "INSERT INTO lexeme_relations VALUES (?, ?, ?, ?)",
                (hashiri_id, hashiru_id, "nominalized_from", "动词连用形的名词化"),
            )
            db.execute(
                "INSERT INTO sense_relations VALUES (?, ?, ?, ?)",
                (keii_senses[0], ikisatsu_senses[0], "near_synonym", "部分语境近义"),
            )
            from extensions import populate_extensions
            populate_extensions(db)
        print(f"已创建样例数据库：{DB_PATH}")
    except Exception:
        db.close()
        DB_PATH.unlink(missing_ok=True)
        raise
    finally:
        db.close()


if __name__ == "__main__":
    create_database()
