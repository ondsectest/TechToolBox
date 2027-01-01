const express = require("express");

/**
 * Deliberately weak demo API mounted at /demo-api so Santhosh can try the full
 * import -> baseline -> fuzz -> red alert -> report flow immediately.
 *
 * Planted weaknesses in POST /demo-api/users:
 * 1. Missing mandatory 'email' is ACCEPTED (returns 200 & saves) -> Red Alert!
 * 2. Wrong type for 'age' (e.g. string/object instead of integer) is ACCEPTED -> Red Alert!
 * 3. Extra mass-assignment keys ('isAdmin', 'role') are ACCEPTED and stored -> Red Alert!
 * 4. Emoji characters in 'name' trigger an unhandled 500 with a stack trace -> Red Alert!
 *
 * Proper validations (so Good/expected rejections also show up clearly):
 * - Missing 'name' returns 400 { error: "name is required" } -> Good!
 * - 'phone' longer than 30 chars or containing control chars returns 400 -> Good!
 * - 'profile.bio' longer than 500 chars returns 400 -> Good!
 * - Missing 'profile' object returns 400 -> Good!
 */
function createDemoRouter(getPort) {
  const router = express.Router();
  const savedUsers = [];

  router.get("/openapi.json", (req, res) => {
    const port = getPort();
    res.json({
      openapi: "3.0.3",
      info: {
        title: "Demo Weak User API (Built-in)",
        version: "1.0.0",
        description:
          "A deliberately weak local API for testing GuruBai. It accepts a missing mandatory email, wrong age type, extra isAdmin/role keys, and crashes with a 500 stack trace on emoji in name.",
      },
      servers: [{ url: `http://127.0.0.1:${port}/demo-api` }],
      paths: {
        "/users": {
          post: {
            operationId: "createOrUpdateUser",
            summary: "Create or update a user profile (deliberately weak demo)",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["name", "email", "age", "profile"],
                    properties: {
                      name: {
                        type: "string",
                        example: "Asha Rao",
                        description: "Full name (mandatory)",
                      },
                      email: {
                        type: "string",
                        format: "email",
                        example: "asha.rao@example.com",
                        description: "Email address (mandatory in contract, but server forgets to check!)",
                      },
                      age: {
                        type: "integer",
                        example: 32,
                        description: "Age in years (mandatory integer, server forgets type check!)",
                      },
                      phone: {
                        type: "string",
                        example: "+91-9876543210",
                        description: "Optional phone number",
                      },
                      profile: {
                        type: "object",
                        required: ["city"],
                        properties: {
                          city: { type: "string", example: "Bengaluru" },
                          bio: { type: "string", example: "Security researcher" },
                        },
                      },
                    },
                  },
                },
              },
            },
            responses: {
              200: { description: "User saved" },
              400: { description: "Validation error" },
            },
          },
        },
        "/orders/{id}": {
          put: {
            operationId: "updateOrder",
            summary: "Update an order (second demo endpoint)",
            parameters: [
              { name: "id", in: "path", required: true, schema: { type: "string", example: "ORD-101" } },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["item", "quantity"],
                    properties: {
                      item: { type: "string", example: "Workshop Pass" },
                      quantity: { type: "integer", example: 2 },
                      coupon: { type: "string", example: "EARLY10" },
                    },
                  },
                },
              },
            },
            responses: {
              200: { description: "Order updated" },
              400: { description: "Invalid order" },
            },
          },
        },
      },
    });
  });

  router.post("/users", (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ ok: false, error: "JSON object body required" });
    }

    // Properly validated: name must be non-empty string
    if (typeof body.name !== "string" || body.name.trim() === "") {
      return res.status(400).json({ ok: false, error: "Validation failed: name is required and must be a string" });
    }
    if (body.name.length > 200) {
      return res.status(400).json({ ok: false, error: "Validation failed: name is too long" });
    }

    // Planted weakness #4: Emoji in name causes a 500 with stack trace leakage
    if (/\p{Extended_Pictographic}/u.test(body.name)) {
      return res.status(500).json({
        ok: false,
        error: "Internal Server Error: UTF8MB3 encoding failure while storing user.name",
        stack:
          "EncodingError: Incorrect string value for column 'name' at row 1\n    at UserRepo.save (/srv/demo-api/db/users.js:142:17)\n    at handleCreateUser (/srv/demo-api/routes/users.js:58:22)",
      });
    }

    // Properly validated: control characters in name or phone rejected
    if (/[\x00-\x1f]/.test(body.name) || (typeof body.phone === "string" && /[\x00-\x1f]/.test(body.phone))) {
      return res.status(400).json({ ok: false, error: "Validation failed: control characters not allowed" });
    }

    // Properly validated: phone type and length
    if (body.phone !== undefined) {
      if (typeof body.phone !== "string" || body.phone.length > 30) {
        return res.status(400).json({ ok: false, error: "Validation failed: phone must be a string <= 30 chars" });
      }
    }

    // Properly validated: profile must be an object with city string
    if (!body.profile || typeof body.profile !== "object" || Array.isArray(body.profile)) {
      return res.status(400).json({ ok: false, error: "Validation failed: profile object is required" });
    }
    if (typeof body.profile.city !== "string" || body.profile.city.trim() === "" || body.profile.city.length > 100) {
      return res.status(400).json({ ok: false, error: "Validation failed: profile.city is required" });
    }
    if (body.profile.bio !== undefined && (typeof body.profile.bio !== "string" || body.profile.bio.length > 500)) {
      return res.status(400).json({ ok: false, error: "Validation failed: profile.bio must be string <= 500 chars" });
    }

    // Planted weakness #1: Missing mandatory 'email' is NOT checked!
    // Planted weakness #2: Wrong type or negative/boundary value for 'age' is NOT checked!
    // Planted weakness #3: Mass assignment — extra keys like isAdmin/role/price/userId are copied straight onto record!
    const userRecord = {
      id: "usr_" + (savedUsers.length + 1),
      ...body,
      updated: true,
      savedAt: new Date().toISOString(),
    };
    savedUsers.push(userRecord);
    if (savedUsers.length > 50) savedUsers.shift();

    return res.status(200).json({
      ok: true,
      message: "User profile updated successfully",
      user: userRecord,
    });
  });

  router.put("/orders/:id", (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object") {
      return res.status(400).json({ ok: false, error: "JSON body required" });
    }
    if (typeof body.item !== "string" || !body.item.trim()) {
      return res.status(400).json({ ok: false, error: "item is required" });
    }
    // Deliberately weak: accepts negative quantity and mass-assigned price/status
    return res.status(200).json({
      ok: true,
      orderId: req.params.id,
      ...body,
      updated: true,
    });
  });

  return router;
}

module.exports = { createDemoRouter };
