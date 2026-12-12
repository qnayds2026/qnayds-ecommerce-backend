
const { prisma } = require("../../config/db");

/**
 * Create a notification for a specific user.
 * Accepts an optional Prisma transaction client.
 * Duplicate notifications are ignored using dedupeKey.
 */
const createNotification = async ({
  userId,
  type,
  title,
  message,
  link = null,
  dedupeKey,
  tx = null,
}) => {
  try {
    if (!userId || !type || !title || !message || !dedupeKey) {
      console.error("Notification skipped: Required fields are missing");
      return null;
    }

    const db = tx || prisma;

    const notification = await db.notification.upsert({
      where: { dedupeKey },
      create: {
        userId,
        type,
        title,
        message,
        link,
        dedupeKey,
      },
      update: {},
    });

    return notification;
  } catch (error) {
    console.error("Notification creation failed:", error.message);
    return null;
  }
};

/**
 * Create notifications for multiple users.
 */
const createManyNotifications = async (notifications = [], tx = null) => {
  if (!Array.isArray(notifications) || notifications.length === 0) {
    return [];
  }

  const valid = notifications
    .filter((n) => n && n.userId && n.type && n.title && n.message && n.dedupeKey)
    .map((n) => ({
      userId: n.userId,
      type: n.type,
      title: n.title,
      message: n.message,
      link: n.link ?? null,
      dedupeKey: n.dedupeKey,
    }));

  if (valid.length === 0) return [];

  const db = tx || prisma;

  // Batch insert in one query when supported, skipping duplicates by dedupeKey.
  if (typeof db.notification.createMany === "function") {
    try {
      await db.notification.createMany({ data: valid, skipDuplicates: true });
      return valid;
    } catch (error) {
      console.error("Batch notification creation failed:", error.message);
      return [];
    }
  }

  const results = await Promise.all(
    valid.map((notification) => createNotification({ ...notification, tx }))
  );

  return results.filter(Boolean);
};

module.exports = {
  createNotification,
  createManyNotifications,
};
