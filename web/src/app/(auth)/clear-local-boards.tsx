"use client";

import { useEffect } from "react";
import { clearAllLocalBoards } from "@/lib/board/local-cache";

export function ClearLocalBoards() {
  useEffect(() => {
    void clearAllLocalBoards();
  }, []);
  return null;
}
