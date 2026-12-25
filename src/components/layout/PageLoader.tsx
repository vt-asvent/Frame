import { LoaderCircle } from "lucide-react";

export default function PageLoader() {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background android:h-full">
      <LoaderCircle className="h-10 w-10 animate-spin text-primary" />
    </div>
  );
}
