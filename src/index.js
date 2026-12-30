export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. API สำหรับดึงข้อมูลทั้งหมด (GET)
    if (url.pathname === "/api/records" && request.method === "GET") {
      try {
        // สร้างตารางอัตโนมัติหากยังไม่มีในฐานข้อมูล D1
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            record_date TEXT NOT NULL,
            person_name TEXT NOT NULL,
            detail TEXT,
            amount REAL NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          )
        `).run();

        const { results } = await env.DB.prepare(
          "SELECT * FROM records ORDER BY record_date DESC, id DESC"
        ).all();

        return Response.json({ success: true, data: results });
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // 2. API สำหรับบันทึกข้อมูลใหม่ (POST)
    if (url.pathname === "/api/records" && request.method === "POST") {
      try {
        const body = await request.json();
        const { record_date, person_name, detail, amount } = body;

        if (!record_date || !person_name || amount === undefined) {
          return Response.json({ success: false, error: "กรุณากรอกข้อมูลให้ครบ" }, { status: 400 });
        }

        await env.DB.prepare(
          "INSERT INTO records (record_date, person_name, detail, amount) VALUES (?, ?, ?, ?)"
        )
          .bind(record_date, person_name.trim(), detail || "-", Number(amount))
          .run();

        return Response.json({ success: true });
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // 3. API สำหรับลบข้อมูล (DELETE)
    if (url.pathname === "/api/records" && request.method === "DELETE") {
      try {
        const id = url.searchParams.get("id");
        if (!id) return Response.json({ success: false, error: "ไม่พบ ID" }, { status: 400 });

        await env.DB.prepare("DELETE FROM records WHERE id = ?").bind(id).run();
        return Response.json({ success: true });
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // 4. ส่งไฟล์หน้าเว็บ (HTML/CSS/JS) จากโฟลเดอร์ public
    return env.ASSETS.fetch(request);
  }
};
