// Loaded only by the integration test worker. Capture each SMTP handoff across restarts.
import fs from "node:fs";
import mail from "nodemailer";
mail.createTransport = () => ({
  async sendMail(mail) {
    fs.appendFileSync(
      process.env.TEST_MAIL_CAPTURE,
      JSON.stringify(mail) + "\n",
    );
    return { messageId: mail.messageId };
  },
});
