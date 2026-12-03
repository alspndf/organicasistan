# Organic Assistant v2

Telegram'dan konuşulan kişisel asistan ve arkadaş. Web paneli (`web/`) yönetim içindir.

## Önce yap
1. **Anahtarları yenile.** Eski zip'te gerçek Telegram token'ı, Anthropic anahtarı ve Google secret'ı vardı. Hepsini yenile.
2. `web/.env.example` ve `bot/.env.example` dosyalarını doldur. `BOT_SECRET` ve `CRON_SECRET` artık zorunlu (sabit yedek şifre kaldırıldı).
3. `DATABASE_URL` Postgres olmalı (şema `postgresql`). Railway'de dosya sistemi geçici olduğu için SQLite çalışmaz.

## Çalıştırma
- `cd web && npm install --legacy-peer-deps && npx prisma db push && npm run dev`
- Panelde **Asistan** sayfasından botu başlat / yeniden başlat. Bot, web'in alt süreci olarak çalışır.
- Bot testi (gerçek Telegram/Claude gerekmez): `cd bot && npm install && npm test`

## Panelde ne var
- **Asistan** (yeni): kişilik, hitap (sen/siz), üslup, "beni tanı" metni, ne kadar sık yazsın, sabah/akşam/sessiz saatler, hafıza yöneticisi (ekle/düzenle/sil).
- Takvim, Haftalık plan, Rutinler, Sohbet, E-posta, Ayarlar (mevcut).

## v2'de düzeltilenler
- Yarına eklenen görevler artık o gün kendiliğinden tetiklenir; gece yarısı sıfırlama var.
- Tarih hesapları İstanbul saatiyle (eskiden UTC: 00:00–03:00 arası yanlış gün).
- Konuşma geçmişi kesilirken bozulup "hata oluştu" döngüsüne sokmuyor.
- Silinen görev yeniden başlatınca geri gelmiyor; görev id'leri benzersiz.
- Aynı saatteki ikinci rutin artık kuruluyor; web'den silinen rutin çalışmıyor.
- Sahte e-posta özeti kaldırıldı; 09:00'daki çift "günün planı" mesajı kaldırıldı.
- Hafıza, kişilik ve rutinler veritabanında (deploy'da kaybolmaz).
- Bot API'leri ve cron endpoint'leri sabit şifre olmadan, kapalı-varsayılan çalışır.

## Bilinen / sıradaki işler
- Web **Sohbet** sayfası hâlâ eski ayrı sınıflandırıcıyı kullanıyor (botun beyniyle aynı değil). Sonraki adım: aynı ajan çekirdeğine bağlamak.
- `cron/email-check` işi oturum gerektiren `/api/email/fetch`'i çağırdığı için çalışmıyor (eskiden de çalışmıyordu).
- Bot web sunucusunun alt süreci: web yeniden başlayınca bot da yeniden başlar. Kalıcı çözüm botu ayrı servis yapmak.
- `legacy_python_mvp/` eski Miro tabanlı sürüm; kullanılmıyor.
