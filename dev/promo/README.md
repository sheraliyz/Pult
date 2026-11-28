# Promo video

`docs/promo/pult-promo.mp4` (16:9) va `docs/promo/pult-promo-vertical.mp4` (9:16): 64 soniya, 60 fps,
musiqa va ovoz effektlari bilan. Hammasi shu papkadagi koddan qayta yig‘iladi. Tashqi rasm, musiqa yoki
shrift ishlatilmagan.

```bash
# 1. Haqiqiy ilovani sinov serveri (dev/mock-server.js) bilan 3x o‘lchamda suratga olish
#    → dev/promo/shots/{light,dark}/p-*.png va har biri yonida elementlar joylashuvi (*.json)
dev/promo/capture.sh dev/promo/shots/light light
dev/promo/capture.sh dev/promo/shots/dark dark

# 2. Video (Linux’da xvfb-run kerak)
xvfb-run -a node_modules/.bin/electron dev/promo/render.js --no-sandbox              # 16:9
xvfb-run -a node_modules/.bin/electron dev/promo/render.js --vertical --no-sandbox   # 9:16

# Tekshirish uchun: alohida kadrlar yoki videoning bir qismi
xvfb-run -a node_modules/.bin/electron dev/promo/render.js --stills 16,25 --out /tmp/p --no-sandbox
xvfb-run -a node_modules/.bin/electron dev/promo/render.js --from 20 --to 30 --out /tmp/p --no-sandbox
```

- `promo.html`, `promo.js`: sahnalar. Har bir kadr vaqtning sof funksiyasi (`seek(t)`). Kamera, kursor,
  yozuvlar va jonli terminal ilovaning suratlari ustida chiziladi. Joylashuvlar `*.json` dan olinadi, shuning
  uchun interfeys o‘zgarsa, suratlarni qayta olish yetarli.
- `sound.js`: musiqa (F major, 120 BPM) va ovoz effektlari noldan sintez qilinadi. Effektlar `promo.js`
  yozib qo‘ygan vaqtlarga tushadi (bosish, tugma, o‘tish). Ovoz balandligi -14 LUFS.
- `render.js`: Electron offscreen → ffmpeg (H.264, BT.709) va AAC ovoz.

Talablar: `ffmpeg`, `xvfb-run`, `ssh-keygen`.
