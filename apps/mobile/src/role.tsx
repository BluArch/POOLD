import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { roles, type Role } from "./theme";
import { getPref, setPref } from "./storage";

/** Home screen for each role. */
export const ROLE_HOME = {
  buying: "/(tabs)/community",
  organizing: "/(tabs)/hub",
} as const;

type RoleState = {
  role: Role;
  colors: (typeof roles)[Role];
  setRole: (role: Role) => void;
};
const Context = createContext<RoleState>({
  role: "buying",
  colors: roles.buying,
  setRole: () => {},
});

export function RoleProvider({ children }: { children: React.ReactNode }) {
  const [role, setRoleState] = useState<Role>("buying");
  const roleChanged = useRef(false);
  useEffect(() => {
    void getPref("poold.role").then((saved) => {
      if (!roleChanged.current && (saved === "buying" || saved === "organizing"))
        setRoleState(saved);
    });
  }, []);
  const setRole = (next: Role) => {
    roleChanged.current = true;
    setRoleState(next);
    void setPref("poold.role", next);
  };
  return (
    <Context.Provider value={{ role, colors: roles[role], setRole }}>
      {children}
    </Context.Provider>
  );
}
export const useRole = () => useContext(Context);
