import { Link } from "react-router-dom";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SimpleEditor } from "@/components/tiptap-templates/simple/simple-editor";

export function AuthorPage() {
  return (
    <div className="route-shell">
      {/* A nav, not a header: the editor below carries the page's own banner
          (its h1 and document actions), and two banner landmarks on one page
          leave a screen reader user with two "top of page" targets. This
          strip is the route back plus display settings. */}
      <nav className="route-banner" aria-label="Tools">
        <Link to="/" className="route-back">
          ← Accessibility Workbench
        </Link>
        <span className="route-banner-tools">
          <ThemeToggle />
          <span className="route-banner-label">Author</span>
        </span>
      </nav>
      <SimpleEditor />
    </div>
  );
}
