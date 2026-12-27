export const moneyUnitHeader = "X-Vaultex-Money-Unit";

export const requirePaiseContract = (req, res, next) => {
  res.set(moneyUnitHeader, "paise");
  res.set("Cache-Control", "no-store");
  if (req.get(moneyUnitHeader) !== "paise")
    return res
      .status(409)
      .json({
        message:
          "Vaultex money contract changed. Refresh or update your app before continuing.",
        code: "MONEY_UNIT_UPDATE_REQUIRED",
      });
  return next();
};
