"""Adapt QQMusicApi 0.9.0 search responses with omitted metadata fields."""
from pathlib import Path
import re

model = Path("/app/qqmusic_api/models/search.py")
source = model.read_text(encoding="utf8")
assert source.count("from pydantic import Field\n") == 1
source = source.replace("from pydantic import Field\n", "import re\nfrom pydantic import Field, model_validator\n")
start = source.index("class SongSearch(Song):")
end = source.index("\nclass ", start)
# Override only the search subclass. The detail, entitlement and stream
# models must continue to validate their original payloads.
source = source[:end] + """
    isonly: int | None = None
    language: int | None = None
    genre: int | None = None
    index_cd: int | None = None
    index_album: int | None = None
    status: int | None = None
    bpm: int | None = None
    ov: int | None = None
    sa: int | None = None
    es: str = ""
    trans_name: str = ""

    @model_validator(mode="before")
    @classmethod
    def read_extra_title(cls, data):
        if isinstance(data, dict) and not data.get("trans_name"):
            extra = data.get("title_extra")
            if isinstance(extra, str):
                extra = extra.strip()
                if (extra.startswith("(") and extra.endswith(")")) or (extra.startswith("（") and extra.endswith("）")):
                    extra = extra[1:-1].strip()
                # Some results contain both a translation and a separate version.
                parts = re.split(r"[)）]\\s*[(（]", extra, maxsplit=1)
                result = {**data, "trans_name": parts[0]}
                if not data.get("subtitle"):
                    if len(parts) == 2:
                        result["subtitle"] = parts[1]
                    elif re.search(r"(?i)\\b(?:live|remix|acoustic|instrumental)\\b|现场|翻唱|伴奏|混音|DJ版", extra):
                        result["subtitle"] = extra
                return result
        return data

""" + source[end:]


def update_fields(text, name, pattern, replacement, expected):
    start = text.index("class " + name + "(")
    end = text.find("\nclass ", start)
    if end == -1:
        end = len(text)
    body, count = re.subn(pattern, replacement, text[start:end], flags=re.M)
    assert count == expected, (name, count, expected)
    return text[:start] + body + text[end:]


source = update_fields(source, "SongSearch",
    r"^(    (?:title_extra|fav_show|desc|desc_icon|hotness_desc|content): str)$", r'\1 = ""', 6)
source = update_fields(source, "SongSearch", r"^    protect: int$", "    protect: int | None = None", 1)
source = update_fields(source, "SongSearch",
    r"^(    vec_hotness: .* = Field\()\)$", r"\1default_factory=list)", 1)
source = update_fields(source, "SearchSelector", r"^(    (?:id|type): int)$", r"\1 = 0", 2)
source = update_fields(source, "SearchByTypeResponse",
    r"^(    (?:song|singer|album|songlist|user|audio_alum|mv): list.* = Field\()$",
    r"\1\n        default_factory=list,", 7)
compile(source, str(model), "exec")
model.write_text(source, encoding="utf8")
