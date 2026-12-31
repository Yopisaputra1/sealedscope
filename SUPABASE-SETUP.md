# SealedScope versi beneran — setup Supabase (gratis, ±10 menit)

Login email asli, peran Penyelenggara / Admin Triager / User Researcher,
report + chat realtime. Modal Rp0 di free tier. Akun dibuat Yopi sendiri —
Rio tidak membuat akun atas nama Yopi.

## Langkah Yopi

1. Buka https://supabase.com → **Start your project** → daftar/login
   (GitHub atau email). Buat **New project** (free): nama `sealedscope`,
   password database simpan sendiri (jangan kirim ke chat), region terdekat
   (Singapore). Tunggu project selesai dibuat.
2. Menu kiri **SQL Editor** → **New query** → paste seluruh isi file
   [`supabase/schema.sql`](supabase/schema.sql) → **Run**.
   Ini membuat tabel `profiles`, `reports`, `messages` + RLS per peran +
   realtime. Aman dijalankan ulang.
3. Menu **Authentication → Sign In / Providers → Email**: pastikan aktif.
   Untuk tes cepat boleh matikan **Confirm email** dulu (nanti nyalakan lagi
   sebelum dipakai publik).
4. Menu **Settings → API**: salin **Project URL** dan **anon / publishable
   key**. Paste ke `frontend/config.js` **dan** `docs/config.js`
   (dua file identik, yang kedua yang live di GitHub Pages):

   ```js
   window.SEALEDSCOPE_SUPABASE = {
     url: "https://xxxx.supabase.co",
     anonKey: "eyJ...",
   };
   ```

   Anon key aman tampil di browser — yang menjaga data adalah RLS.
   **Jangan pernah** paste `service_role` key ke file/chat mana pun.
5. Commit/push dua file config itu (atau kirim URL + anon key ke Rio untuk
   dipush — anon key bukan rahasia). Selama config kosong, web otomatis
   jalan sebagai demo lokal seperti sekarang.
6. Buka web → panel **Real app** → daftar 3 akun email untuk tes:
   penyelenggara, admin, user. Semua akun baru otomatis peran
   `researcher` (tidak bisa naik peran sendiri — itu disengaja).
7. Naikkan peran lewat **SQL Editor** (ganti emailnya):

   ```sql
   update public.profiles set role = 'program' where email = 'penyelenggara@contoh.com';
   update public.profiles set role = 'admin'   where email = 'admin@contoh.com';
   ```

8. Tes alur: login sebagai user → buat report → kirim chat. Login admin di
   browser lain/HP → report yang sama kelihatan → balas chat (masuk realtime
   tanpa refresh) → ubah status/tier. User lain tidak bisa lihat report itu.

## Keamanan (jujur)

- RLS: researcher hanya lihat report/chat miliknya; program+admin lihat
  semua report; chat append-only; peran tidak bisa diubah dari API.
- Nominal ask **tidak pernah** disimpan plain di database — hanya referensi
  sealed on-chain (`sealed_ask_ref`). Chat jangan dipakai menulis nominal.
- Free tier cukup untuk demo/hackathon. Sebelum mainnet/dana asli: nyalakan
  confirm email, audit RLS, backup, dan pertimbangkan tier berbayar.
