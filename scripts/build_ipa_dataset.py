#!/usr/bin/env python3
"""
Build 100% IPA-official-PDF-derived dataset for the Public Edition of
PM 午前II (科目A-2) Exam Prep Tool.

Input:
  - Official IPA past exam question PDFs (*_pm_am2_qs.pdf) published by IPA
  - scripts/ipa_answer_keys.json (factual official IPA answer key table)

Output:
  - data/questions.json
  - data/images/<id>.png (cropped directly from official IPA PDFs)

No third-party commercial textbook or proprietary explanation text is used.
"""

import argparse
import concurrent.futures
import datetime
import json
import os
import re
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_IPA_DIR = ROOT / "ipa_pdfs"
ANSWER_KEYS_PATH = ROOT / "scripts" / "ipa_answer_keys.json"
DATA_DIR = ROOT / "data"
IMAGES_DIR = DATA_DIR / "images"

PDFTOPPM = os.environ.get("PDFTOPPM", "/opt/homebrew/bin/pdftoppm")
TESSERACT = os.environ.get("TESSERACT", "/opt/homebrew/bin/tesseract")

EXAM_SESSIONS = [
    ("H28", 2016, "平成28年度 春期", "2016h28h_pm_am2_qs.pdf"),
    ("H29", 2017, "平成29年度 春期", "2017h29h_pm_am2_qs.pdf"),
    ("H30", 2018, "平成30年度 春期", "2018h30h_pm_am2_qs.pdf"),
    ("H31", 2019, "平成31年度 春期", "2019h31h_pm_am2_qs.pdf"),
    ("R02", 2020, "令和2年度 10月試験", "2020r02o_pm_am2_qs.pdf"),
    ("R03", 2021, "令和3年度 秋期", "2021r03a_pm_am2_qs.pdf"),
    ("R04", 2022, "令和4年度 秋期", "2022r04a_pm_am2_qs.pdf"),
    ("R05", 2023, "令和5年度 秋期", "2023r05a_pm_am2_qs.pdf"),
    ("R06", 2024, "令和6年度 秋期", "2024r06a_pm_am2_qs.pdf"),
    ("R07", 2025, "令和7年度 秋期", "2025r07a_pm_am2_qs.pdf"),
]

# Official IPA Exam Syllabus-aligned Categories (original taxonomy)
CATEGORIES = [
    {"id": "pm-integration", "group": "プロジェクトマネジメント（中核分野）", "name": "統合・価値実現・ガバナンス", "isPmCore": True},
    {"id": "pm-scope", "group": "プロジェクトマネジメント（中核分野）", "name": "スコープ・WBS・変更管理", "isPmCore": True},
    {"id": "pm-schedule", "group": "プロジェクトマネジメント（中核分野）", "name": "スケジュール・進捗管理", "isPmCore": True},
    {"id": "pm-cost", "group": "プロジェクトマネジメント（中核分野）", "name": "コスト・工数見積り・EVM", "isPmCore": True},
    {"id": "pm-quality", "group": "プロジェクトマネジメント（中核分野）", "name": "品質マネジメント", "isPmCore": True},
    {"id": "pm-resource", "group": "プロジェクトマネジメント（中核分野）", "name": "資源・チーム・ステークホルダ", "isPmCore": True},
    {"id": "pm-risk", "group": "プロジェクトマネジメント（中核分野）", "name": "リスク・不確かさ管理", "isPmCore": True},
    {"id": "pm-procurement", "group": "プロジェクトマネジメント（中核分野）", "name": "調達・契約マネジメント", "isPmCore": True},
    {"id": "rel-dev", "group": "関連分野（開発・サービス・法務・セキュリティ）", "name": "システム開発技術・手法", "isPmCore": False},
    {"id": "rel-service", "group": "関連分野（開発・サービス・法務・セキュリティ）", "name": "サービスマネジメント・運用", "isPmCore": False},
    {"id": "rel-strategy", "group": "関連分野（開発・サービス・法務・セキュリティ）", "name": "システム企画・法務・戦略", "isPmCore": False},
    {"id": "rel-security", "group": "関連分野（開発・サービス・法務・セキュリティ）", "name": "情報セキュリティ", "isPmCore": False},
]
CAT_BY_ID = {c["id"]: c for c in CATEGORIES}


def read_png_rows(png_path: Path):
    data = png_path.read_bytes()
    pos = 8
    w = h = bdepth = ctype = 0
    idat = []
    while pos < len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        ct = data[pos + 4:pos + 8]
        cd = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ct == b"IHDR":
            w, h, bdepth, ctype, _, _, _ = struct.unpack(">IIBBBBB", cd)
        elif ct == b"IDAT":
            idat.append(cd)
    bpp = 3 if ctype == 2 else 1
    stride = w * bpp
    raw = zlib.decompress(b"".join(idat))
    rows = []
    prev = bytearray(stride)
    idx = 0
    for _ in range(h):
        ft = raw[idx]
        idx += 1
        scan = bytearray(raw[idx:idx + stride])
        idx += stride
        if ft == 1:
            for i in range(bpp, stride):
                scan[i] = (scan[i] + scan[i - bpp]) & 0xFF
        elif ft == 2:
            for i in range(stride):
                scan[i] = (scan[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(stride):
                left = scan[i - bpp] if i >= bpp else 0
                scan[i] = (scan[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(stride):
                a = scan[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                scan[i] = (scan[i] + pr) & 0xFF
        rows.append(scan)
        prev = scan
    return w, h, bpp, ctype, rows


def trim_png_whitespace(png_path: Path, pad: int = 16):
    w, h, bpp, ctype, rows = read_png_rows(png_path)
    top = 0
    while top < h and all(v >= 245 for v in rows[top]):
        top += 1
    if top == h:
        return
    bottom = h - 1
    while bottom > top and all(v >= 245 for v in rows[bottom]):
        bottom -= 1

    left, right = w, 0
    for y in range(top, bottom + 1):
        row = rows[y]
        for x in range(w):
            off = x * bpp
            if (bpp == 3 and (row[off] < 245 or row[off + 1] < 245 or row[off + 2] < 245)) or (bpp == 1 and row[off] < 245):
                if x < left:
                    left = x
                break
        for x in range(w - 1, right - 1, -1):
            off = x * bpp
            if (bpp == 3 and (row[off] < 245 or row[off + 1] < 245 or row[off + 2] < 245)) or (bpp == 1 and row[off] < 245):
                if x > right:
                    right = x
                break

    top = max(0, top - pad)
    bottom = min(h - 1, bottom + pad)
    left = max(0, left - pad)
    right = min(w - 1, right + pad)
    nw, nh = right - left + 1, bottom - top + 1
    if nw <= 0 or nh <= 0:
        return

    out_raw = bytearray()
    lo, ro = left * bpp, (right + 1) * bpp
    for y in range(top, bottom + 1):
        out_raw.append(0)
        out_raw.extend(rows[y][lo:ro])

    def chunk(ct: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(ct + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + ct + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", nw, nh, 8, ctype, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(out_raw), 6)) + chunk(b"IEND", b"")
    png_path.write_bytes(png_bytes)


def detect_ipa_questions_on_pdf(pdf_path: Path):
    """Detect exact (page_1idx, y_ratio_start, y_ratio_end) for all 25 questions in an IPA AM2 PDF."""
    with tempfile.TemporaryDirectory() as d:
        subprocess.check_call([PDFTOPPM, "-png", "-r", "72", str(pdf_path), os.path.join(d, "pg")], stderr=subprocess.DEVNULL)
        pgs = sorted(Path(d).glob("pg-*.png"))
        page_hits = {}
        page_dims = {}
        for pg_idx, pg in enumerate(pgs, start=1):
            if pg_idx <= 2 or pg_idx == len(pgs):
                continue
            w, h, bpp, _, rows = read_png_rows(pg)
            page_dims[pg_idx] = (w, h)
            y_top_lim, y_bot_lim = int(h * 0.06), int(h * 0.90)
            x_scan_start, x_scan_end = int(w * 0.08), int(w * 0.30)

            line_rows = []
            for y in range(y_top_lim, y_bot_lim):
                row = rows[y]
                fx = None
                for x in range(x_scan_start, x_scan_end):
                    if row[x * bpp] < 200:
                        fx = x
                        break
                if fx is not None:
                    line_rows.append((y, fx))
            if not line_rows:
                continue

            lines = []
            for y, fx in line_rows:
                if not lines or y - lines[-1][1] > 3:
                    lines.append([y, y, fx])
                else:
                    lines[-1][1] = y
                    if fx < lines[-1][2]:
                        lines[-1][2] = fx

            body_xs = sorted(ln[2] for ln in lines if int(w * 0.133) <= ln[2] <= int(w * 0.23))
            if not body_xs:
                continue
            body_x = body_xs[len(body_xs) // 3]

            cand = []
            for ly0, ly1, lmin_x in lines:
                lh = ly1 - ly0 + 1
                diff = (body_x - lmin_x) / w
                if 6 <= lh <= 18 and 0.095 <= lmin_x / w <= 0.133 and 0.020 <= diff <= 0.058:
                    # Verify substantial kanji ink ('問') inside the left-margin box (filters dust specks)
                    toi_ink = 0
                    x_box_end = min(w, lmin_x + int(w * 0.028))
                    for yy in range(ly0, ly1 + 1):
                        r = rows[yy]
                        for xx in range(lmin_x, x_box_end):
                            if r[xx * bpp] < 200:
                                toi_ink += 1
                    mid = (ly0 + ly1) // 2
                    right_ink = sum(1 for x in range(int(w * 0.18), int(w * 0.75)) if rows[mid][x * bpp] < 200)
                    if toi_ink >= 14 and right_ink >= 4:
                        cand.append((ly0, ly1, lmin_x))

            if cand:
                page_hits[pg_idx] = cand

        crops = []
        qno = 0
        for pg_idx in sorted(page_hits.keys()):
            w, h = page_dims[pg_idx]
            cand = page_hits[pg_idx]
            for i, (ly0, ly1, _) in enumerate(cand):
                qno += 1
                y0_ratio = max(0.05, (ly0 - 8) / h)
                y1_ratio = (cand[i + 1][0] - 10) / h if i + 1 < len(cand) else 0.905
                crops.append({
                    "questionNo": qno,
                    "page": pg_idx,
                    "y0_ratio": y0_ratio,
                    "y1_ratio": y1_ratio,
                    "page_w_pt": w,
                    "page_h_pt": h,
                })
        if len(crops) != 25:
            raise RuntimeError(f"{pdf_path.name}: expected 25 questions, detected {len(crops)}")
        return crops


def render_crop_and_ocr(pdf_path: Path, crop: dict, out_png: Path, dpi: int = 180):
    scale = dpi / 72.0
    pw_px = int(round(crop["page_w_pt"] * scale))
    ph_px = int(round(crop["page_h_pt"] * scale))
    x_px = int(round(pw_px * 0.07))
    w_px = int(round(pw_px * 0.87))
    y_px = int(round(ph_px * crop["y0_ratio"]))
    h_px = max(40, int(round(ph_px * (crop["y1_ratio"] - crop["y0_ratio"]))))

    tmp_prefix = out_png.with_name("_tmp_" + out_png.stem)
    subprocess.check_call([
        PDFTOPPM, "-png", "-r", str(dpi),
        "-f", str(crop["page"]), "-l", str(crop["page"]),
        "-x", str(x_px), "-y", str(y_px), "-W", str(w_px), "-H", str(h_px),
        "-singlefile", str(pdf_path), str(tmp_prefix),
    ], stderr=subprocess.DEVNULL)
    Path(f"{tmp_prefix}.png").rename(out_png)
    trim_png_whitespace(out_png, pad=16)

    ocr = subprocess.check_output(
        [TESSERACT, str(out_png), "stdout", "-l", "jpn+eng", "--psm", "6"],
        text=True,
        stderr=subprocess.DEVNULL,
    )
    lines = [l.strip() for l in ocr.splitlines() if l.strip()]
    return "\n".join(lines)


def normalize_for_dedup(text: str) -> str:
    # Remove question number prefix (問12 etc.) and whitespace/punctuation for similarity matching
    t = re.sub(r"^[問間閉同]\s*\d{1,2}\s*", "", text)
    t = re.sub(r"[\s　、。，．,\.\-\(\)（）「」『』“”\"':：;；!！?？]", "", t)
    return t.lower()


def char_ngrams(s: str, n: int = 3) -> set:
    if len(s) < n:
        return {s} if s else set()
    return {s[i:i + n] for i in range(len(s) - n + 1)}


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


CATEGORY_RULES = [
    ("pm-risk", ["リスク", "EMV", "期待金額価値", "定性的リスク", "定量的リスク", "感度分析", "デシジョンツリー", "デルファイ", "コンティンジェンシ", "不確かさ"]),
    ("pm-cost", ["EVM", "CPI", "SPI", "EAC", "ETC", "BAC", "EV", "PV", "AC", "COCOMO", "ファンクションポイント", "FP法", "工数", "予算", "コスト", "生産性", "見積", "損益分岐", "NPV", "正味現在価値", "ROI", "人月"]),
    ("pm-schedule", ["クリティカルパス", "クリティカルチェーン", "アローダイアグラム", "PERT", "フロート", "余裕日数", "クラッシング", "ファストトラッキング", "スケジュール", "ガントチャート", "バッファ", "最早", "最遅", "リード", "ラグ", "進捗", "バーンダウン", "ベロシティ"]),
    ("pm-procurement", ["調達", "契約", "請負", "準委任", "派遣", "RFP", "RFI", "レンタル", "リース", "SLA", "SLM", "ベンダ", "外注", "下請", "供給者", "インセンティブ契約", "実費償還", "定額契約"]),
    ("pm-quality", ["品質", "パレート", "特性要因", "管理図", "散布図", "ヒストグラム", "QC", "欠陥", "バグ", "レビュー", "インスペクション", "ウォークスルー", "品質コスト", "信頼度成長", "テスト密度", "メトリクス"]),
    ("pm-resource", ["RACI", "責任分担", "ステークホルダ", "チーム", "タックマン", "ブルックス", "リーダーシップ", "コンフリクト", "集団思考", "要員", "山積み", "山崩し", "組織", "マトリックス組織", "PMO", "エンゲージメント", "コミュニケーション", "教育", "モチベーション"]),
    ("pm-scope", ["スコープ", "WBS", "ワークパッケージ", "変更管理", "変更要求", "構成管理", "コンフィギュレーション", "ベースライン", "ローリングウェーブ", "スコープクリープ", "要求事項"]),
    ("pm-integration", ["プロジェクト憲章", "JIS Q 21500", "PMBOK", "プロジェクトガバナンス", "プロジェクトライフサイクル", "プロセス群", "プロジェクトマネジメント計画", "組織のプロセス資産", "テーラリング", "価値実現", "教訓", "終結", "傾向分析", "差異分析", "是正処置", "予防処置"]),
    ("rel-security", ["セキュリティ", "攻撃", "脆弱性", "暗号", "認証", "ゼロトラスト", "マルウェア", "ランサムウェア", "ファイアウォール", "WAF", "IDS", "IPS", "CSIRT", "SOC", "インシデント", "権限", "XSS", "SQLインジェクション", "CSRF", "DKIM", "SPF", "DMARC", "TLS", "PKI", "電子署名", "バイオメトリクス", "サンドボックス", "サプライチェーン"]),
    ("rel-service", ["ITIL", "サービスデスク", "インシデント管理", "問題管理", "変更管理", "可用性", "稼働率", "MTBF", "MTTR", "キャパシティ", "BCP", "事業継続", "RTO", "RPO", "バックアップ", "システム監査", "サービスマネジメント", "JIS Q 20000"]),
    ("rel-strategy", ["著作権", "特許", "不正競争防止", "個人情報保護", "労働者派遣", "民法", "商法", "契約不適合", "瑕疵", "コンプライアンス", "コーポレートガバナンス", "経営戦略", "ポートフォリオ", "SWOT", "バランススコアカード", "エンタープライズアーキテクチャ", "システム化構想", "企画プロセス", "投資対効果", "TCO", "BPR", "DX"]),
    ("rel-dev", ["アジャイル", "スクラム", "スプリント", "XP", "エクストリーム", "テスト駆動", "TDD", "リファクタリング", "リバースエンジニアリング", "UML", "ユースケース", "クラス図", "シーケンス図", "状態遷移", "オブジェクト指向", "カプセル化", "ポリモーフィズム", "モジュール結合", "モジュール強度", "DevOps", "CI/CD", "マイクロサービス", "コンテナ", "設計", "結合テスト", "単体テスト", "ブラックボックステスト", "ホワイトボックステスト", "同値分割", "境界値", "共通フレーム", "SLCP", "スパイラル", "プロトタイピング", "ウォーターフォール", "インクリメンタル", "クリーンルーム", "リーン"]),
]


def classify_category(q_text: str, qno_in_exam: int) -> str:
    # In IPA PM AM2, Q1-Q15 are almost always PM Core; Q16-Q25 are Related fields
    text_l = q_text.lower()
    best_cat = None
    best_hits = 0
    for cat_id, kws in CATEGORY_RULES:
        hits = sum(1 for kw in kws if kw.lower() in text_l)
        # Apply structural prior from IPA exam question numbering (Q1-15 = PM Core, Q16-25 = Related)
        is_pm = cat_id.startswith("pm-")
        bonus = 0.6 if (qno_in_exam <= 15 and is_pm) or (qno_in_exam >= 16 and not is_pm) else 0.0
        score = hits + (bonus if hits > 0 else 0.0)
        if score > best_hits:
            best_hits = score
            best_cat = cat_id
    if best_cat:
        return best_cat
    return "pm-integration" if qno_in_exam <= 15 else "rel-dev"


def is_noisy_ocr_phrase(s: str) -> bool:
    # Reject OCR artifacts like 'リスDORE', 'ASュニ', 'PIT ...'
    if re.search(r"[A-Z]{2,}[ァ-ヶーぁ-ん]|[ァ-ヶーぁ-ん][A-Z]{2,}", s):
        # Allow legitimate acronyms like 'JIS Q', 'PMBOK', 'EVM', 'RACI', 'ITIL', 'COCOMO', 'PERT', 'SLA', 'WBS', 'PMO', 'RFP', 'NPV', 'ROI', 'SQL', 'XSS', 'CSRF', 'UML', 'BCP', 'DX', 'AI', 'PC'
        cleaned = re.sub(r"\b(JIS|PMBOK|EVM|EMV|RACI|ITIL|COCOMO|PERT|SLA|SLM|WBS|PMO|RFP|RFI|NPV|ROI|SQL|XSS|CSRF|UML|BCP|RTO|RPO|MTBF|MTTR|KPI|KGI|TCO|BPR|SWOT|TDD|XP|CI|CD|DX|AI|PC|IT|IS|OS|IP|DNS|TLS|PKI|SPF|DKIM|DMARC|SOC|CSIRT|WAF|IDS|IPS|SLCP|FP|CPI|SPI|EAC|ETC|BAC|EV|PV|AC)\b", "", s)
        if re.search(r"[A-Z]{2,}[ァ-ヶーぁ-ん]|[ァ-ヶーぁ-ん][A-Z]{2,}", cleaned):
            return True
    if len(re.findall(r"[A-Za-z0-9]", s)) > len(s) * 0.65 and not re.search(r"(JIS|PMBOK|COCOMO|ITIL|RACI|EVM|PERT|UML)", s):
        return True
    return False


def extract_auto_title(q_text: str, cat_name: str, latest_code: str) -> str:
    clean = re.sub(r"^[問間閉同]\s*\d{1,2}\s*", "", q_text).replace("\n", "")
    # Prefer clean Japanese quoted term like “...” or 「...」
    for m in re.finditer(r"[“「『\"]([^”」』\"]{3,26})[”」』\"]", clean):
        term = re.sub(r"\s+", "", m.group(1))
        if len(term) >= 3 and not is_noisy_ocr_phrase(term):
            return term
    first = re.split(r"[。？?]", clean)[0]
    first = re.sub(r"\s+", " ", first).strip()
    if len(first) > 32:
        first = first[:32] + "…"
    if len(first) >= 6 and not is_noisy_ocr_phrase(first):
        return first
    return f"{cat_name}（{latest_code}）"


def build_original_study_note(q: dict) -> str:
    """Generate 100% original study guidance (no commercial book prose)."""
    cat = CAT_BY_ID[q["categoryId"]]
    refs = " / ".join(f"{a['sessionLabel']} 問{a['questionNo']}" for a in q["appearances"])
    lines = [
        f"【出典】独立行政法人情報処理推進機構（IPA） プロジェクトマネージャ試験 午前Ⅱ（{refs}）",
        f"【IPA公式正解】{q['answer']}",
        f"【分類】{cat['group']} ＞ {cat['name']}",
    ]
    if q["appearanceCount"] >= 2:
        lines.append(f"【出題傾向】直近10年間で {q['appearanceCount']} 回出題された流用・頻出問題です。定番知識として確実に定着させましょう。")
    if q["isCalculation"]:
        lines.append("【学習ポイント】計算・定量問題枠です。公式や算出手順を紙に書いて検算する習慣をつけると本番で安定して得点できます。")
    else:
        lines.append("【学習ポイント】正解選択肢だけでなく、他の誤り選択肢がどの用語・プロセスの説明なのかも確認しておくと、類題や言い換え出題にも対応できます。")
    lines.append("※ 右側の「AI講師に質問する」または「AIで詳細解説を生成」を使うと、選択肢ごとの詳しい比較解説をその場で作成・保存できます。")
    return "\n".join(lines)


MODERN_KEYWORDS = [
    ("JIS Q 21500", "JIS Q 21500準拠"),
    ("21500", "JIS Q 21500準拠"),
    ("PMBOK", "PMBOK標準"),
    ("価値", "価値実現・成果重視"),
    ("アジャイル", "アジャイル・ハイブリッド"),
    ("スクラム", "アジャイル・スクラム"),
    ("スプリント", "アジャイル・スクラム"),
    ("テーラリング", "テーラリング"),
    ("ガバナンス", "プロジェクトガバナンス"),
    ("ステークホルダ", "ステークホルダ共創"),
    ("エンゲージメント", "ステークホルダ共創"),
    ("ゼロトラスト", "最新セキュリティ動向"),
    ("サプライチェーン", "サプライチェーン管理"),
    ("DevOps", "モダン開発手法"),
    ("マイクロサービス", "モダンアーキテクチャ"),
    ("SLA", "サービスレベル管理"),
    ("ITIL", "サービスマネジメント"),
    ("PMO", "PMO・組織マネジメント"),
    ("契約", "調達・契約法務"),
    ("著作権", "法務・知的財産"),
    ("個人情報", "法務・コンプライアンス"),
]

CALC_KEYWORDS = [
    "EVM", "CPI", "SPI", "EAC", "ETC", "BAC",
    "アローダイアグラム", "クリティカルパス", "PERT", "余裕日数", "フロート", "クラッシング",
    "EMV", "期待金額価値", "ファンクションポイント", "COCOMO", "工数", "人月", "稼働率", "MTBF", "MTTR",
    "損益分岐点", "正味現在価値", "NPV", "計算", "何日", "何万円", "何人", "何%", "何％",
]

CLASSIC_ANCHOR_KEYWORDS = [
    "RACI", "責任分担", "定性的リスク", "リスク対応", "WBS", "プロジェクト憲章",
    "変更管理", "構成管理", "パレート", "特性要因", "管理図", "品質コスト",
    "クリティカルチェーン", "タックマン", "ブルックス", "デルファイ", "請負", "準委任", "派遣", "RFP",
]


def compute_2027_prediction(q: dict):
    years = sorted({a["year"] for a in q["appearances"]}, reverse=True)
    count = len(years)
    latest = years[0]
    reasons = []

    # 1. Reuse frequency in H28-R07 (max 35)
    if count >= 4:
        freq_score = 35
        reasons.append(f"直近10年で{count}回出題の超頻出")
    elif count == 3:
        freq_score = 28
        reasons.append(f"直近10年で{count}回頻出")
    elif count == 2:
        freq_score = 19
        reasons.append("直近10年で2回出題（流用実績あり）")
    else:
        freq_score = 9

    # 2. 2027 (R09) cycle & recency (max 30)
    has_2yr_odd = (2025 in years and 2023 in years) or (2025 in years and 2021 in years)
    has_3yr = (2024 in years and 2021 in years)
    if has_2yr_odd:
        cycle_score = 30
        reasons.append("2027年周期一致（隔年奇数年度：2023/2025→2027予測）")
    elif has_3yr:
        cycle_score = 28
        reasons.append("2027年周期一致（3年周期：2021→2024→2027予測）")
    elif latest == 2025:
        cycle_score = 23
        reasons.append("直近R07（2025）出題・2年周期候補")
    elif latest == 2024:
        cycle_score = 24
        reasons.append("直近R06（2024）出題・3年周期候補")
    elif latest == 2023:
        cycle_score = 21
        reasons.append("R05（2023）出題・流用狙い目期間")
    elif latest == 2022:
        cycle_score = 16
        reasons.append("R04（2022）出題")
    elif latest >= 2019:
        cycle_score = 12
    else:
        cycle_score = 8

    # 3. PM Core & Modern Syllabus ver 5.5 fit (max 25)
    combined = f"{q['category']} {q['title']} {q['questionText']}"
    syllabus_score = 14 if q["isPmCore"] else 9
    if q["isPmCore"]:
        reasons.append("PM中核分野（本番約60%配分）")

    matched_modern = []
    for kw, label in MODERN_KEYWORDS:
        if kw.lower() in combined.lower() and label not in matched_modern:
            matched_modern.append(label)
    if matched_modern:
        syllabus_score = min(25, syllabus_score + min(11, 5 + 3 * len(matched_modern)))
        reasons.append(f"現行シラバス重点（{matched_modern[0]}）")

    # 4. Calculation / Classic anchor (max 10)
    is_calc = any(kw.lower() in combined.lower() for kw in CALC_KEYWORDS)
    is_classic = any(kw.lower() in combined.lower() for kw in CLASSIC_ANCHOR_KEYWORDS)
    anchor_score = 0
    if is_calc:
        anchor_score += 7
        reasons.append("定番計算・定量問題枠")
    if is_classic:
        anchor_score = min(10, anchor_score + 6)
        if not is_calc:
            reasons.append("毎年定番テーマ")

    total = max(15, min(100, freq_score + cycle_score + syllabus_score + anchor_score))
    if total >= 59:
        rank = "S"
    elif total >= 51:
        rank = "A"
    elif total >= 43:
        rank = "B"
    else:
        rank = "C"

    return total, rank, reasons[:4], is_calc


def main():
    parser = argparse.ArgumentParser(description="Build IPA-only public dataset (H28-R07)")
    parser.add_argument("--ipa-dir", type=Path, default=DEFAULT_IPA_DIR, help="Directory containing official IPA *_pm_am2_qs.pdf files")
    args = parser.parse_args()

    if not args.ipa_dir.exists():
        raise SystemExit(f"IPA PDF directory not found: {args.ipa_dir}")

    answer_keys = json.loads(ANSWER_KEYS_PATH.read_text(encoding="utf-8"))
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    # Clean old images
    for old in IMAGES_DIR.glob("*.png"):
        old.unlink()

    print(f"1) Detecting 25 question boundaries across 10 official IPA PDFs in {args.ipa_dir}...")
    tasks = []
    for era, year, session_label, fname in EXAM_SESSIONS:
        pdf_path = args.ipa_dir / fname
        if not pdf_path.exists():
            raise SystemExit(f"Missing IPA PDF: {pdf_path}")
        crops = detect_ipa_questions_on_pdf(pdf_path)
        ans_list = answer_keys[era]
        print(f"   {era} ({session_label}): 25/25 detected")
        for c in crops:
            qno = c["questionNo"]
            raw_id = f"{era.lower()}-q{qno:02d}"
            tasks.append({
                "rawId": raw_id,
                "era": era,
                "year": year,
                "sessionLabel": session_label,
                "questionNo": qno,
                "code": f"{era}-{qno}",
                "answer": ans_list[qno - 1],
                "pdfPath": pdf_path,
                "crop": c,
                "pngPath": IMAGES_DIR / f"{raw_id}.png",
            })

    print(f"2) Rendering cropped PNGs and running OCR for {len(tasks)} official IPA questions (8 workers)...")
    def worker(t):
        txt = render_crop_and_ocr(t["pdfPath"], t["crop"], t["pngPath"], dpi=180)
        return t["rawId"], txt

    ocr_map = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(worker, t) for t in tasks]
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            rid, txt = fut.result()
            ocr_map[rid] = txt
            done += 1
            if done % 50 == 0 or done == len(tasks):
                print(f"   Progress: {done}/{len(tasks)}")

    print("3) Deduplicating cross-year reused questions (keeping latest year's IPA image)...")
    # Process newest -> oldest so the canonical entry always uses the latest IPA PDF image
    tasks_newest_first = sorted(tasks, key=lambda t: (-t["year"], t["questionNo"]))
    canonical = []
    removed_pngs = []

    for t in tasks_newest_first:
        txt = ocr_map[t["rawId"]]
        norm = normalize_for_dedup(txt)
        ng = char_ngrams(norm, 3)

        matched_entry = None
        if len(norm) >= 25:
            best_sim = 0.0
            for entry in canonical:
                if entry["answer"] != t["answer"]:
                    continue
                sim = jaccard(ng, entry["_ngrams"])
                if sim >= 0.72 and sim > best_sim:
                    best_sim = sim
                    matched_entry = entry

        app_obj = {
            "code": t["code"],
            "era": t["era"],
            "year": t["year"],
            "sessionLabel": t["sessionLabel"],
            "questionNo": t["questionNo"],
        }

        if matched_entry is not None:
            matched_entry["appearances"].append(app_obj)
            removed_pngs.append(t["pngPath"])
        else:
            cat_id = classify_category(txt, t["questionNo"])
            cat = CAT_BY_ID[cat_id]
            canonical.append({
                "id": t["rawId"],
                "group": cat["group"],
                "categoryId": cat_id,
                "category": cat["name"],
                "isPmCore": cat["isPmCore"],
                "title": extract_auto_title(txt, cat["name"], t["code"]),
                "appearances": [app_obj],
                "latestYear": t["year"],
                "appearanceCount": 1,
                "answer": t["answer"],
                "questionText": txt,
                "imagePath": f"data/images/{t['rawId']}.png",
                "citation": f"出典：独立行政法人情報処理推進機構（IPA） {t['sessionLabel']} プロジェクトマネージャ試験 午前Ⅱ 問{t['questionNo']}",
                "_ngrams": ng,
            })

    # Clean unused duplicate PNGs
    for p in removed_pngs:
        if p.exists():
            p.unlink()

    print(f"   250 yearly questions -> {len(canonical)} unique questions ({len(removed_pngs)} cross-year exact/near duplicates merged!)")

    print("4) Computing 2027 prediction scores and generating original study notes...")
    rank_counts = {"S": 0, "A": 0, "B": 0, "C": 0}
    cat_counts = {c["id"]: 0 for c in CATEGORIES}
    final_questions = []

    for q in canonical:
        q.pop("_ngrams", None)
        q["appearances"].sort(key=lambda a: (-a["year"], a["questionNo"]))
        q["latestYear"] = q["appearances"][0]["year"]
        q["appearanceCount"] = len(q["appearances"])

        score, rank, reasons, is_calc = compute_2027_prediction(q)
        q["predictionScore"] = score
        q["predictionRank"] = rank
        q["predictionReasons"] = reasons
        q["isCalculation"] = is_calc
        q["explanation"] = build_original_study_note(q)
        rank_counts[rank] += 1
        cat_counts[q["categoryId"]] += 1
        final_questions.append(q)

    final_questions.sort(key=lambda x: (-x["predictionScore"], -x["latestYear"], x["id"]))

    categories_meta = []
    for c in CATEGORIES:
        categories_meta.append({**c, "count": cat_counts[c["id"]]})

    dataset = {
        "meta": {
            "title": "プロジェクトマネージャ試験 午前II（科目A-2）過去問対策データセット（IPA公式過去問 H28〜R07）",
            "source": "独立行政法人情報処理推進機構（IPA）公表 プロジェクトマネージャ試験 午前Ⅱ 過去問題（平成28年度〜令和7年度）",
            "modificationNote": "学習ツールでの表示・検索・AI質問対応のため、IPA公表PDFからのトリミング切り出しおよびOCRによるテキスト化（一部改変）を行っています。分類・予測スコア・学習ガイドは本プロジェクト独自に作成したものです。",
            "targetExamYear": 2027,
            "totalYearlyQuestions": 250,
            "totalQuestions": len(final_questions),
            "rankDistribution": rank_counts,
            "generatedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).isoformat(timespec="seconds"),
            "categories": categories_meta,
        },
        "questions": final_questions,
    }

    (DATA_DIR / "questions.json").write_text(json.dumps(dataset, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"DONE! Wrote {len(final_questions)} unique IPA questions -> {DATA_DIR / 'questions.json'}")
    print(f"Rank distribution: {rank_counts}")


if __name__ == "__main__":
    main()
