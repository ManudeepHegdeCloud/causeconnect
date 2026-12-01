const NGO_CATEGORIES = [
  "education",
  "healthcare",
  "food",
  "environment",
  "animal_welfare",
  "women_empowerment",
  "child_welfare",
  "other",
];

const CATEGORY_LABELS = {
  education: "Education",
  healthcare: "Healthcare",
  food: "Food",
  environment: "Environment",
  animal_welfare: "Animal welfare",
  women_empowerment: "Women empowerment",
  child_welfare: "Child welfare",
  other: "Other causes",
};

const VERIFICATION_STATUSES = [
  "discovered",
  "pending_verification",
  "verified",
  "rejected",
];

const RADIUS_PRESETS_KM = [2, 5, 10, 15, 25];

const SOURCE_TYPES = ["Google Maps", "web_directory", "official_site", "manual"];

module.exports = {
  NGO_CATEGORIES,
  CATEGORY_LABELS,
  VERIFICATION_STATUSES,
  RADIUS_PRESETS_KM,
  SOURCE_TYPES,
};
