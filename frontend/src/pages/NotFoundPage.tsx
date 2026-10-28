import { Link } from "react-router-dom";
import { Compass, Home } from "lucide-react";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/misc";
import { Panel } from "../components/ui/panel";

export function NotFoundPage() {
  return (
    <Panel className="mx-auto max-w-lg">
      <EmptyState
        icon={<Compass aria-hidden />}
        title="Page not found"
        description="This page does not exist, or your account does not have access to it."
        action={
          <Button asChild variant="primary">
            <Link to="/">
              <Home aria-hidden />
              Go to the dashboard
            </Link>
          </Button>
        }
      />
    </Panel>
  );
}
