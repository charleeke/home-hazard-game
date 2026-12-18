# Expert Labeling (branch `expert-labeling`)

โหมดให้ผู้เชี่ยวชาญ PT label จุดเสี่ยงล้มบนภาพ แบบอิสระและ blinded (reference standard สำหรับเทียบกับ multimodal AI)

## ไฟล์
- `index.html` — frontend (ปุ่ม "สำหรับผู้เชี่ยวชาญ · Expert Labeling" ที่หน้าแรก; โค้ดเกมเดิมไม่เปลี่ยน)
- `Code.gs` — Apps Script เดิม เพิ่ม router 2 บรรทัดใน `doPost` (`routeExpertPost_`)
- `ExpertLabel.gs` — backend ใหม่ทั้งหมด (ผู้ใช้/token/ภาพ/label/export) ไม่มีรหัสผ่านในไฟล์
- `ai-bench/prompt_v3.txt`, `ai-bench/config_v3.json` — prompt และหมวดของ AI ชุดเดียวกับหมวดใน `ExpertLabel.gs` (category_version `v3-2026-12-18`)

## ตั้งค่า Apps Script (ครั้งเดียว)
1. เพิ่ม `ExpertLabel.gs` เป็นไฟล์ใหม่ และใช้ `Code.gs` ฉบับนี้ (มี router 2 บรรทัด)
2. ใน `setupExpertAccounts()` ใส่รหัสชั่วคราวของผู้ดูแล (อย่างน้อย 8 ตัวอักษร) รันครั้งเดียว แล้ว **ลบรหัสออกจากโค้ดทันที** ห้าม commit รหัสผ่าน
3. Deploy > New version (Execute as: Me, Access: Anyone)
4. ล็อกอิน `admin` ด้วยรหัสชั่วคราว → ระบบบังคับเปลี่ยนรหัส → ตั้ง username/รหัสของ EXP1–3 ในหน้า admin → นำเข้าภาพ

## หลักการ
- รหัสผ่านเก็บเป็น salted SHA-256 ใน Script Properties; token อยู่ใน CacheService (ผู้เชี่ยวชาญ 6 ชม., admin 2 ชม.)
- server ระบุตัวผู้ใช้จาก token เท่านั้น; ผู้เชี่ยวชาญไม่ได้รับกรอบของเกม, room_type, view_group, house_id หรือ label ของคนอื่น
- นำเข้าภาพ: ชื่อ `Hxx_Pyy`, JPEG ด้านยาว 1500–2048 px, ไม่มี EXIF, ไม่ซ้ำเนื้อหา
