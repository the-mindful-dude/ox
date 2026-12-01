import * as SeparatorPrimitive from "@radix-ui/react-separator";
import { cn } from "@/lib/utils";

function Separator({ className, orientation = "horizontal", decorative = true, ...props }: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return <SeparatorPrimitive.Root decorative={decorative} orientation={orientation} className={cn("ui-separator", orientation === "vertical" ? "ui-separator--vertical" : "ui-separator--horizontal", className)} {...props} />;
}

export { Separator };