import { describeTarget } from "../dev-data.seed";

describe("describeTarget", () => {
  it("shows host and database of DATABASE_URL without the credentials", () => {
    const target = describeTarget({
      DATABASE_URL: "postgresql://user:secret@db.example.com:5432/tedi_staging?sslmode=require",
    });

    expect(target).toBe("db.example.com/tedi_staging");
    expect(target).not.toContain("secret");
  });

  it("shows host, port and database of the DB_* variables", () => {
    expect(describeTarget({ DB_HOST: "localhost", DB_PORT: "5433", DB_DATABASE: "tedi" })).toBe(
      "localhost:5433/tedi",
    );
  });

  it("does not echo a DATABASE_URL it cannot parse", () => {
    expect(describeTarget({ DATABASE_URL: "not a url secret" })).toBe("DATABASE_URL");
  });
});
