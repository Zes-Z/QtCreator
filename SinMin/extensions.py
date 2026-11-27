"""Hand-written learning content for the six sample lexemes."""

from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "sinmin.sqlite3"

EXTENSIONS = [
    (1, "story", "同一表记，两种生活", "「生物」读作「せいぶつ」时，指有生命的东西，也可指学校里的生物课。看到它时，先问自己：这里谈的是生命，还是课堂？", "https://kotobank.jp/word/生物-546254"),
    (2, "memory_tip", "从读音判断场景", "「なま」让人联想到“生的”。「生物（なまもの）」通常出现在食品、保存与冷藏的语境中。它和「生物（せいぶつ）」共享表记，却是另一条学习词条。", "https://kotobank.jp/word/生物-546254"),
    (3, "etymology", "纵线与横线", "「経」原指织物的纵线，「緯」原指横线。两种线交织成布，也为“事情如何发展、交织而成”提供了容易记忆的意象。词典还收有经线与纬线等义项。", "https://kotobank.jp/word/経緯-431210"),
    (4, "story", "说清事情的来龙去脉", "「いきさつ」侧重一件事发生后的经过和内情。它可以写作「経緯」，但看到这两个字时，不能自动按「けいい」读；要结合语境判断。", "https://kotobank.jp/word/経緯-431210"),
    (5, "memory_tip", "从动作到词形", "「走る」是动词。把它变为连用形，会得到「走り」；它也能进一步成为一个独立使用的名词。向上刷到下一张卡，试着区分这两种身份。", None),
    (6, "story", "一张卡，两条联系", "「走り」既对应「走る」的连用形，也能作为名词表示跑的动作或方式。学习时可以记住它的来源，同时把它当作可独立使用的词来理解。", "https://kotobank.jp/word/走り-601266"),
]


def populate_extensions(db):
    for lexeme_id, content_type, title, body, source_url in EXTENSIONS:
        exists = db.execute(
            "SELECT 1 FROM lexeme_extensions WHERE lexeme_id = ? AND content_type = ? AND title = ?",
            (lexeme_id, content_type, title),
        ).fetchone()
        if not exists:
            db.execute(
                "INSERT INTO lexeme_extensions(lexeme_id, content_type, title, body, source_url) VALUES (?, ?, ?, ?, ?)",
                (lexeme_id, content_type, title, body, source_url),
            )


if __name__ == "__main__":
    with sqlite3.connect(DB_PATH) as db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("""CREATE TABLE IF NOT EXISTS lexeme_extensions (
          id INTEGER PRIMARY KEY,
          lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
          content_type TEXT NOT NULL CHECK (content_type IN ('etymology', 'story', 'memory_tip')),
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          source_url TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0
        )""")
        populate_extensions(db)
    print("扩展学习内容已写入数据库")
