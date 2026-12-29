# pip install telethon
# پێویستە zsign لەسەر سێرڤەر دامەزرابێت: https://github.com/zhlynn/zsign
import asyncio, html, os, plistlib, re, secrets, zipfile
from pathlib import Path
from urllib.parse import quote
from telethon import TelegramClient, events

API_ID = int(os.environ["API_ID"])          # my.telegram.org
API_HASH = os.environ["API_HASH"]
BOT_TOKEN = os.environ["BOT_TOKEN"]         # @BotFather
OWNER_ID = int(os.environ["OWNER_ID"])      # ئایدی تێلیگرامی خۆت
BASE_URL = os.environ["BASE_URL"].rstrip("/")  # https://domain.com/apps
WEB_DIR = Path(os.environ["WEB_DIR"])       # /var/www/html/apps
P12 = os.environ["P12_PATH"]
P12_PASS = os.environ["P12_PASS"]
PROFILE = os.environ["PROFILE_PATH"]        # .mobileprovision

bot = TelegramClient("signbot", API_ID, API_HASH)

def app_info(ipa):
    with zipfile.ZipFile(ipa) as z:
        name = next(n for n in z.namelist()
                    if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", n))
        p = plistlib.loads(z.read(name))
    return (p["CFBundleIdentifier"],
            p.get("CFBundleShortVersionString", "1.0"),
            p.get("CFBundleDisplayName") or p.get("CFBundleName", "App"))

@bot.on(events.NewMessage(incoming=True))
async def handle(event):
    if event.sender_id != OWNER_ID:
        return
    if not (event.file and (event.file.name or "").lower().endswith(".ipa")):
        await event.reply("فایلێکی ‎.ipa بنێرە.")
        return

    folder = WEB_DIR / secrets.token_urlsafe(12)
    folder.mkdir(parents=True)
    src, out = folder / "input.ipa", folder / "app.ipa"
    msg = await event.reply("داگرتن...")
    try:
        await event.download_media(file=str(src))
        await msg.edit("واژۆکردن...")
        proc = await asyncio.create_subprocess_exec(
            "zsign", "-k", P12, "-p", P12_PASS, "-m", PROFILE,
            "-o", str(out), "-z", "5", str(src),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        log, _ = await proc.communicate()
        if proc.returncode != 0:
            await msg.edit("هەڵە:\n" + log.decode(errors="ignore")[-1500:])
            return

        bundle_id, version, title = app_info(out)
        url = f"{BASE_URL}/{folder.name}"
        manifest = {"items": [{
            "assets": [{"kind": "software-package", "url": f"{url}/app.ipa"}],
            "metadata": {"bundle-identifier": bundle_id,
                         "bundle-version": version,
                         "kind": "software", "title": title}}]}
        with open(folder / "manifest.plist", "wb") as f:
            plistlib.dump(manifest, f)

        link = ("itms-services://?action=download-manifest&url="
                + quote(f"{url}/manifest.plist", safe=""))
        (folder / "index.html").write_text(
            '<meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<h2>{html.escape(title)}</h2>'
            f'<a style="font-size:28px" href="{html.escape(link)}">Install</a>',
            encoding="utf-8")
        await msg.edit(f"تەواو بوو. لە Safari بیکەرەوە:\n{url}/index.html")
    except Exception as e:
        await msg.edit(f"هەڵە: {e}")
    finally:
        src.unlink(missing_ok=True)

bot.start(bot_token=BOT_TOKEN)
bot.run_until_disconnected()
