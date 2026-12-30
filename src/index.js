const KG_PER_BASKET = 40;
const WAGE_PER_BASKET = 10;

async function ensureFeedRecordsTable(db) {
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS feed_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        record_date TEXT NOT NULL,
        factory_name TEXT NOT NULL,
        baskets INTEGER NOT NULL,
        weight_kg REAL NOT NULL,
        wage_baht REAL NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `)
    .run();
}

function parseAndValidateRecord(body) {
  const recordDate = typeof body?.record_date === "string" ? body.record_date.trim() : "";
  const factoryName = typeof body?.factory_name === "string" ? body.factory_name.trim() : "";
  const baskets = Number(body?.baskets);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) {
    return { error: "กรุณาระบุวันที่ให้ถูกต้อง (YYYY-MM-DD)" };
  }
  if (!factoryName) {
    return { error: "กรุณาระบุชื่อโรงงาน" };
  }
  if (!Number.isInteger(baskets) || baskets <= 0) {
    return { error: "กรุณาระบุจำนวนเข่งเป็นจำนวนเต็มที่มากกว่า 0" };
  }

  return {
    record_date: recordDate,
    factory_name: factoryName,
    baskets,
    weight_kg: baskets * KG_PER_BASKET,
    wage_baht: baskets * WAGE_PER_BASKET,
  };
}

function extractRecordId(url, bodyId) {
  const pathMatch = url.pathname.match(/^\/api\/(?:feed-records|records)\/(\d+)$/);
  const rawId = pathMatch?.[1] ?? url.searchParams.get("id") ?? bodyId;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }
  return id;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isFeedApi =
      url.pathname === "/api/feed-records" ||
      url.pathname === "/api/records" ||
      /^\/api\/(?:feed-records|records)\/\d+$/.test(url.pathname);

    if (isFeedApi) {
      if (!env.DB) {
        return Response.json(
          { success: false, error: "ยังไม่ได้เชื่อมต่อฐานข้อมูล D1 (binding: DB)" },
          { status: 500 }
        );
      }

      try {
        await ensureFeedRecordsTable(env.DB);

        // 1. ดึงข้อมูลทั้งหมด (GET) พร้อมรองรับตัวกรอง month (YYYY-MM) และ factory
        if (request.method === "GET") {
          const month = url.searchParams.get("month")?.trim() || "";
          const factory = url.searchParams.get("factory")?.trim() || "";

          const conditions = [];
          const params = [];

          if (month && /^\d{4}-\d{2}$/.test(month)) {
            conditions.push("record_date LIKE ?");
            params.push(`${month}-%`);
          }
          if (factory) {
            conditions.push("factory_name = ?");
            params.push(factory);
          }

          const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
          const sql = `SELECT id, record_date, factory_name, baskets, weight_kg, wage_baht, created_at FROM feed_records ${whereClause} ORDER BY record_date DESC, id DESC`;
          const stmt = params.length > 0 ? env.DB.prepare(sql).bind(...params) : env.DB.prepare(sql);
          const { results } = await stmt.all();

          return Response.json({ success: true, data: results });
        }

        // 2. บันทึกข้อมูลใหม่ (POST)
        if (request.method === "POST") {
          const body = await request.json();
          const parsed = parseAndValidateRecord(body);
          if (parsed.error) {
            return Response.json({ success: false, error: parsed.error }, { status: 400 });
          }

          const result = await env.DB.prepare(
            "INSERT INTO feed_records (record_date, factory_name, baskets, weight_kg, wage_baht) VALUES (?, ?, ?, ?, ?)"
          )
            .bind(
              parsed.record_date,
              parsed.factory_name,
              parsed.baskets,
              parsed.weight_kg,
              parsed.wage_baht
            )
            .run();

          return Response.json(
            {
              success: true,
              data: {
                id: result.meta?.last_row_id ?? null,
                ...parsed,
              },
            },
            { status: 201 }
          );
        }

        // 3. แก้ไขข้อมูลเดิม (PUT / PATCH)
        if (request.method === "PUT" || request.method === "PATCH") {
          const body = await request.json();
          const id = extractRecordId(url, body?.id);
          if (!id) {
            return Response.json({ success: false, error: "ไม่พบ ID ของรายการที่ต้องการแก้ไข" }, { status: 400 });
          }

          const parsed = parseAndValidateRecord(body);
          if (parsed.error) {
            return Response.json({ success: false, error: parsed.error }, { status: 400 });
          }

          const result = await env.DB.prepare(
            "UPDATE feed_records SET record_date = ?, factory_name = ?, baskets = ?, weight_kg = ?, wage_baht = ? WHERE id = ?"
          )
            .bind(
              parsed.record_date,
              parsed.factory_name,
              parsed.baskets,
              parsed.weight_kg,
              parsed.wage_baht,
              id
            )
            .run();

          if ((result.meta?.changes ?? 0) === 0) {
            return Response.json({ success: false, error: "ไม่พบรายการที่ต้องการแก้ไข" }, { status: 404 });
          }

          return Response.json({
            success: true,
            data: { id, ...parsed },
          });
        }

        // 4. ลบข้อมูล (DELETE)
        if (request.method === "DELETE") {
          const id = extractRecordId(url);
          if (!id) {
            return Response.json({ success: false, error: "ไม่พบ ID ของรายการที่ต้องการลบ" }, { status: 400 });
          }

          const result = await env.DB.prepare("DELETE FROM feed_records WHERE id = ?").bind(id).run();
          if ((result.meta?.changes ?? 0) === 0) {
            return Response.json({ success: false, error: "ไม่พบรายการที่ต้องการลบ" }, { status: 404 });
          }

          return Response.json({ success: true });
        }

        return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // ส่งไฟล์หน้าเว็บ (HTML/CSS/JS) จากโฟลเดอร์ public
    return env.ASSETS.fetch(request);
  },
};
