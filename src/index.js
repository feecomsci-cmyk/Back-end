const DEFAULT_TARE_KG_PER_BASKET = 3;
const FEED_PRICE_PER_KG = 4.5;
const WAGE_PER_BASKET = 10;

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

async function addColumnIfMissing(db, existingCols, columnName, columnDef) {
  if (existingCols.has(columnName)) return false;
  try {
    await db.prepare(`ALTER TABLE feed_records ADD COLUMN ${columnName} ${columnDef}`).run();
    return true;
  } catch (err) {
    if (!String(err?.message || "").toLowerCase().includes("duplicate column")) {
      throw err;
    }
    return false;
  }
}

async function ensureFeedRecordsTable(db) {
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS feed_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        record_date TEXT NOT NULL,
        factory_name TEXT NOT NULL,
        gross_weight_per_basket REAL NOT NULL DEFAULT 0,
        gross_weight_per_basket_2 REAL DEFAULT NULL,
        tare_weight_per_basket REAL NOT NULL DEFAULT 3,
        baskets INTEGER NOT NULL,
        weight_kg REAL NOT NULL,
        feed_cost_baht REAL NOT NULL DEFAULT 0,
        wage_baht REAL NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `)
    .run();

  // อัปเดตคอลัมน์ให้อัตโนมัติหากเป็นตารางเวอร์ชันเก่า เพื่อไม่ให้ข้อมูลเดิมหาย
  const { results: tableInfo } = await db.prepare("PRAGMA table_info(feed_records)").all();
  const existingCols = new Set((tableInfo || []).map((col) => col.name));

  const addedGrossPerBasket = await addColumnIfMissing(
    db,
    existingCols,
    "gross_weight_per_basket",
    "REAL NOT NULL DEFAULT 0"
  );
  await addColumnIfMissing(
    db,
    existingCols,
    "gross_weight_per_basket_2",
    "REAL DEFAULT NULL"
  );
  await addColumnIfMissing(
    db,
    existingCols,
    "tare_weight_per_basket",
    `REAL NOT NULL DEFAULT ${DEFAULT_TARE_KG_PER_BASKET}`
  );
  const addedFeedCost = await addColumnIfMissing(
    db,
    existingCols,
    "feed_cost_baht",
    "REAL NOT NULL DEFAULT 0"
  );

  // เติมค่าตั้งต้นให้ข้อมูลเก่าที่บันทึกไว้ก่อนเพิ่มคอลัมน์
  if (addedGrossPerBasket) {
    await db
      .prepare(
        "UPDATE feed_records SET gross_weight_per_basket = ROUND((weight_kg / baskets) + ?, 2) WHERE gross_weight_per_basket = 0 AND baskets > 0"
      )
      .bind(DEFAULT_TARE_KG_PER_BASKET)
      .run();
  }
  if (addedFeedCost) {
    await db
      .prepare(
        "UPDATE feed_records SET feed_cost_baht = ROUND(weight_kg * ?, 2) WHERE feed_cost_baht = 0 AND weight_kg > 0"
      )
      .bind(FEED_PRICE_PER_KG)
      .run();
  }
}

function parseAndValidateRecord(body) {
  const recordDate = typeof body?.record_date === "string" ? body.record_date.trim() : "";
  const factoryName = typeof body?.factory_name === "string" ? body.factory_name.trim() : "";
  const grossPerBasketRaw = body?.gross_weight_per_basket;
  const grossPerBasket2Raw = body?.gross_weight_per_basket_2;
  const tarePerBasketRaw = body?.tare_weight_per_basket;
  const basketsRaw = body?.baskets;

  const grossPerBasketNum = Number(grossPerBasketRaw);
  const hasGross2 =
    grossPerBasket2Raw !== undefined && grossPerBasket2Raw !== null && grossPerBasket2Raw !== "";
  const grossPerBasket2Num = hasGross2 ? Number(grossPerBasket2Raw) : null;
  const hasTareInput =
    tarePerBasketRaw !== undefined && tarePerBasketRaw !== null && tarePerBasketRaw !== "";
  const tarePerBasketNum = hasTareInput ? Number(tarePerBasketRaw) : DEFAULT_TARE_KG_PER_BASKET;
  const baskets = Number(basketsRaw);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) {
    return { error: "กรุณาระบุวันที่ให้ถูกต้อง (YYYY-MM-DD)" };
  }
  if (!factoryName) {
    return { error: "กรุณาระบุชื่อโรงงาน" };
  }
  if (
    grossPerBasketRaw === undefined ||
    grossPerBasketRaw === null ||
    grossPerBasketRaw === "" ||
    !Number.isFinite(grossPerBasketNum)
  ) {
    return { error: "กรุณาระบุน้ำหนักชั่งต่อเข่ง ช่องที่ 1 (กก.) ให้ถูกต้อง" };
  }
  if (hasGross2 && (!Number.isFinite(grossPerBasket2Num) || grossPerBasket2Num < 0)) {
    return { error: "กรุณาระบุน้ำหนักชั่งต่อเข่ง ช่องที่ 2 (กก.) ให้ถูกต้อง (ต้องไม่น้อยกว่า 0)" };
  }
  if (!Number.isFinite(tarePerBasketNum) || tarePerBasketNum < 0) {
    return { error: "กรุณาระบุน้ำหนักเข่งเปล่า (กก.) ให้ถูกต้อง (ต้องไม่น้อยกว่า 0)" };
  }
  const gross_weight_per_basket = round2(grossPerBasketNum);
  const gross_weight_per_basket_2 = hasGross2 ? round2(grossPerBasket2Num) : null;
  const tare_weight_per_basket = round2(tarePerBasketNum);
  const totalGrossPerBasket = round2(gross_weight_per_basket + (gross_weight_per_basket_2 ?? 0));

  if (totalGrossPerBasket < tare_weight_per_basket) {
    return {
      error: `น้ำหนักชั่งรวมต่อเข่ง (${totalGrossPerBasket} กก.) ต้องมากกว่าหรือเท่ากับน้ำหนักเข่งเปล่า ${tare_weight_per_basket} กก.`,
    };
  }
  if (!Number.isInteger(baskets) || baskets <= 0) {
    return { error: "กรุณาระบุจำนวนเข่ง (กะบะ) เป็นจำนวนเต็มที่มากกว่า 0" };
  }

  const netWeightPerBasket = round2(Math.max(0, totalGrossPerBasket - tare_weight_per_basket));
  const weight_kg = round2(netWeightPerBasket * baskets);
  const feed_cost_baht = round2(weight_kg * FEED_PRICE_PER_KG);
  const wage_baht = round2(baskets * WAGE_PER_BASKET);

  return {
    record_date: recordDate,
    factory_name: factoryName,
    gross_weight_per_basket,
    gross_weight_per_basket_2,
    tare_weight_per_basket,
    baskets,
    weight_kg,
    feed_cost_baht,
    wage_baht,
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

        // 1. ดึงข้อมูลทั้งหมด (GET) รองรับตัวกรอง month, factory, start_date, end_date
        if (request.method === "GET") {
          const month = url.searchParams.get("month")?.trim() || "";
          const factory = url.searchParams.get("factory")?.trim() || "";
          const startDate = url.searchParams.get("start_date")?.trim() || "";
          const endDate = url.searchParams.get("end_date")?.trim() || "";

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
          if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            conditions.push("record_date >= ?");
            params.push(startDate);
          }
          if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            conditions.push("record_date <= ?");
            params.push(endDate);
          }

          const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
          const sql = `
            SELECT
              id,
              record_date,
              factory_name,
              gross_weight_per_basket,
              gross_weight_per_basket_2,
              tare_weight_per_basket,
              baskets,
              weight_kg,
              feed_cost_baht,
              wage_baht,
              created_at
            FROM feed_records
            ${whereClause}
            ORDER BY record_date DESC, id DESC
          `;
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
            `INSERT INTO feed_records
              (record_date, factory_name, gross_weight_per_basket, gross_weight_per_basket_2, tare_weight_per_basket, baskets, weight_kg, feed_cost_baht, wage_baht)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(
              parsed.record_date,
              parsed.factory_name,
              parsed.gross_weight_per_basket,
              parsed.gross_weight_per_basket_2,
              parsed.tare_weight_per_basket,
              parsed.baskets,
              parsed.weight_kg,
              parsed.feed_cost_baht,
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
            return Response.json(
              { success: false, error: "ไม่พบ ID ของรายการที่ต้องการแก้ไข" },
              { status: 400 }
            );
          }

          const parsed = parseAndValidateRecord(body);
          if (parsed.error) {
            return Response.json({ success: false, error: parsed.error }, { status: 400 });
          }

          const result = await env.DB.prepare(
            `UPDATE feed_records
             SET record_date = ?, factory_name = ?, gross_weight_per_basket = ?, gross_weight_per_basket_2 = ?, tare_weight_per_basket = ?, baskets = ?, weight_kg = ?, feed_cost_baht = ?, wage_baht = ?
             WHERE id = ?`
          )
            .bind(
              parsed.record_date,
              parsed.factory_name,
              parsed.gross_weight_per_basket,
              parsed.gross_weight_per_basket_2,
              parsed.tare_weight_per_basket,
              parsed.baskets,
              parsed.weight_kg,
              parsed.feed_cost_baht,
              parsed.wage_baht,
              id
            )
            .run();

          if ((result.meta?.changes ?? 0) === 0) {
            return Response.json(
              { success: false, error: "ไม่พบรายการที่ต้องการแก้ไข" },
              { status: 404 }
            );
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
            return Response.json(
              { success: false, error: "ไม่พบ ID ของรายการที่ต้องการลบ" },
              { status: 400 }
            );
          }

          const result = await env.DB.prepare("DELETE FROM feed_records WHERE id = ?").bind(id).run();
          if ((result.meta?.changes ?? 0) === 0) {
            return Response.json(
              { success: false, error: "ไม่พบรายการที่ต้องการลบ" },
              { status: 404 }
            );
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
